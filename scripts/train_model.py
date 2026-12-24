#!/usr/bin/env python3
"""Gomoku-Lite pure NumPy training, DAgger, INT8 quantization and GML1 export.

Network (per-candidate pointwise policy scorer):
  500 -> Dense(64) -> ReLU -> Dense(64) -> ReLU -> Dense(1) -> scalar logit

Training minimizes softmax cross-entropy across K candidates of each position
plus an L2 penalty (loss = CE + l2 * sum(W^2)), with Adam and global norm
gradient clipping.  Model actions during phase B come from the pretrained
network (DAgger), while labels always come from the tactical teacher.
"""

import os

# Keep BLAS thread pools small on the 2-core training box (avoid 64-thread thrash).
os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("MKL_NUM_THREADS", "2")

import argparse  # noqa: E402
import base64  # noqa: E402
import copy  # noqa: E402
import gc  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import struct  # noqa: E402
import time  # noqa: E402
from datetime import datetime, timezone  # noqa: E402

import numpy as np  # noqa: E402

# ---------------------------------------------------------------------------
# Constants (feature & model format contract)
# ---------------------------------------------------------------------------

INPUT_SIZE = 500
PATCH_RADIUS = 5
PATCH_SIZE = 11
BOARD_SIZE = 15
CELL_COUNT = BOARD_SIZE * BOARD_SIZE
DIRECTIONS = ((1, 0), (0, 1), (1, 1), (1, -1))

HIDDEN1 = 64
HIDDEN2 = 64
OUTPUT_SIZE = 1
PARAMETER_COUNT = 36289

FORMAT_NAME = "GML1"
MODEL_NAME = "Gomoku-Lite"
MODEL_VERSION = "1.0.0"
FEATURE_VERSION = "local11-v1"
QUANTIZATION = "int8-per-output-row"

SCORE_FIVE = 1000000
SCORE_OPEN_FOUR = 100000
SCORE_RUSH_FOUR = 15000
SCORE_OPEN_THREE = 6000
SCORE_RUSH_THREE = 1000
DEFENSE_WEIGHT = 0.85

TEACHER_TEMPERATURE = 0.55
TEACHER_UNIFORM_MIX = 0.04
DOUBLE_THREAT_BONUS = 180000.0

CENTER_INDEX = 7 * BOARD_SIZE + 7

# Geometry lookup tables built once.
_PATCH_DY = np.array([dy for dy in range(-5, 6) for dx in range(-5, 6)], dtype=np.int64)
_PATCH_DX = np.array([dx for dy in range(-5, 6) for dx in range(-5, 6)], dtype=np.int64)
_NBR5_DY = np.array([dy for dy in range(-2, 3) for dx in range(-2, 3) if (dx != 0 or dy != 0)], dtype=np.int64)
_NBR5_DX = np.array([dx for dy in range(-2, 3) for dx in range(-2, 3) if (dx != 0 or dy != 0)], dtype=np.int64)
_RUN_T = np.arange(-14, 15, dtype=np.int64)
_WINDOW_COLS = np.array([[s + 4 + j for j in range(5)] for s in range(-4, 1)], dtype=np.intp)
_WINDOW_CENTER_MASK = _WINDOW_COLS == 4
_CENTER_POOL = [y * 15 + x for y in range(5, 10) for x in range(5, 10)]


def _build_d4_permutations():
    perms = np.empty((8, CELL_COUNT), dtype=np.int64)
    for s in range(8):
        for old in range(CELL_COUNT):
            x = old % BOARD_SIZE
            y = old // BOARD_SIZE
            if s == 0:
                nx, ny = x, y
            elif s == 1:
                nx, ny = 14 - y, x
            elif s == 2:
                nx, ny = 14 - x, 14 - y
            elif s == 3:
                nx, ny = y, 14 - x
            elif s == 4:
                nx, ny = 14 - x, y
            elif s == 5:
                nx, ny = x, 14 - y
            elif s == 6:
                nx, ny = y, x
            else:
                nx, ny = 14 - y, 14 - x
            perms[s, old] = ny * BOARD_SIZE + nx
    return perms


_D4_PERM = _build_d4_permutations()


def _build_feature_tables():
    patch_safe = np.zeros((225, 121), dtype=np.intp)
    patch_valid = np.zeros((225, 121), dtype=bool)
    nbr5_safe = np.zeros((225, 24), dtype=np.intp)
    nbr5_valid = np.zeros((225, 24), dtype=bool)
    nbr5_denom = np.ones(225, dtype=np.float64)
    run_safe = np.zeros((4, 225, 29), dtype=np.intp)
    run_valid = np.zeros((4, 225, 29), dtype=bool)

    imm_idx = np.zeros((4, 8, 225), dtype=np.intp)
    imm_valid = np.zeros((4, 8, 225), dtype=bool)
    imm_offs = (-4, -3, -2, -1, 1, 2, 3, 4)
    slots = np.array(
        [[imm_offs.index(o) for o in range(s, s + 5) if o != 0] for s in range(-4, 1)],
        dtype=np.intp,
    )  # (5, 4)
    imm_win_valid = np.ones((4, 5, 225), dtype=bool)

    for c in range(225):
        cx, cy = c % 15, c // 15
        for j in range(121):
            bx = cx + int(_PATCH_DX[j])
            by = cy + int(_PATCH_DY[j])
            ok = 0 <= bx < 15 and 0 <= by < 15
            patch_valid[c, j] = ok
            patch_safe[c, j] = by * 15 + bx if ok else 0
        for j in range(24):
            bx = cx + int(_NBR5_DX[j])
            by = cy + int(_NBR5_DY[j])
            ok = 0 <= bx < 15 and 0 <= by < 15
            nbr5_valid[c, j] = ok
            nbr5_safe[c, j] = by * 15 + bx if ok else 0
        nbr5_denom[c] = max(1, int(nbr5_valid[c].sum()))

        for d, (dx, dy) in enumerate(DIRECTIONS):
            for j, t in enumerate(_RUN_T.tolist()):
                bx = cx + t * dx
                by = cy + t * dy
                ok = 0 <= bx < 15 and 0 <= by < 15
                run_valid[d, c, j] = ok
                run_safe[d, c, j] = by * 15 + bx if ok else 0
            for k, t in enumerate(imm_offs):
                bx = cx + t * dx
                by = cy + t * dy
                ok = 0 <= bx < 15 and 0 <= by < 15
                imm_valid[d, k, c] = ok
                imm_idx[d, k, c] = by * 15 + bx if ok else 0

    for d in range(4):
        for w in range(5):
            s = slots[w]
            imm_win_valid[d, w] = (
                imm_valid[d, s[0]] & imm_valid[d, s[1]] & imm_valid[d, s[2]] & imm_valid[d, s[3]]
            )

    return (patch_safe, patch_valid, nbr5_safe, nbr5_valid, nbr5_denom,
            run_safe, run_valid, imm_idx, imm_valid, slots, imm_win_valid)


(_PATCH_SAFE, _PATCH_VALID, _NBR5_SAFE, _NBR5_VALID, _NBR5_DENOM,
 _RUN_SAFE, _RUN_VALID, _IMM_IDX, _IMM_VALID, _IMM_SLOTS, _IMM_WIN_VALID) = _build_feature_tables()


# ---------------------------------------------------------------------------
# D4 symmetries
# ---------------------------------------------------------------------------

def d4_index(index, sym):
    if not isinstance(index, (int, np.integer)) or isinstance(index, bool):
        raise ValueError(f"Invalid board index: {index!r}")
    if index < 0 or index >= CELL_COUNT:
        raise ValueError(f"Board index out of range: {index!r}")
    return int(_D4_PERM[int(sym) % 8, int(index)])


def d4_transform(board, sym, last_move=-1, indices=None):
    """Return (new_board, new_indices, new_last_move) under one of 8 D4 symmetries."""
    arr = np.asarray(board, dtype=np.int8).reshape(-1)
    if arr.size != CELL_COUNT:
        raise ValueError("board must contain 225 cells")
    perm = _D4_PERM[int(sym) % 8]
    nb = np.empty(CELL_COUNT, dtype=np.int8)
    nb[perm] = arr  # nb[new_index] = old_board[old_index] where perm[old] == new
    nlast = int(perm[int(last_move)]) if (last_move is not None and int(last_move) >= 0) else -1
    if indices is None:
        nindices = None
    else:
        nindices = [int(perm[int(c)]) for c in indices]
    return nb, nindices, nlast


# ---------------------------------------------------------------------------
# Pure-Python rule helpers (semantics aligned with src/engine.js)
# ---------------------------------------------------------------------------

def _board_list(board):
    return np.asarray(board, dtype=np.int32).reshape(-1).tolist()


def _inspect_py(bl, ix, iy, player, dx, dy):
    left_run = 0
    x = ix - dx
    y = iy - dy
    while 0 <= x < 15 and 0 <= y < 15 and bl[y * 15 + x] == player:
        left_run += 1
        x -= dx
        y -= dy
    right_run = 0
    x = ix + dx
    y = iy + dy
    while 0 <= x < 15 and 0 <= y < 15 and bl[y * 15 + x] == player:
        right_run += 1
        x += dx
        y += dy
    open_ends = 0
    lx = ix - (left_run + 1) * dx
    ly = iy - (left_run + 1) * dy
    if 0 <= lx < 15 and 0 <= ly < 15 and bl[ly * 15 + lx] == 0:
        open_ends += 1
    rx = ix + (right_run + 1) * dx
    ry = iy + (right_run + 1) * dy
    if 0 <= rx < 15 and 0 <= ry < 15 and bl[ry * 15 + rx] == 0:
        open_ends += 1
    return left_run, right_run, left_run + 1 + right_run, open_ends


def inspect_line(board, index, player, dx, dy):
    if not isinstance(index, (int, np.integer)) or isinstance(index, bool):
        return {"count": 1, "leftRun": 0, "rightRun": 0, "openEnds": 0}
    ix = int(index) % 15
    iy = int(index) // 15
    bl = _board_list(board)
    if not (0 <= int(index) < 225):
        return {"count": 1, "leftRun": 0, "rightRun": 0, "openEnds": 0}
    left_run, right_run, count, open_ends = _inspect_py(bl, ix, iy, player, dx, dy)
    return {"count": count, "leftRun": left_run, "rightRun": right_run, "openEnds": open_ends}


def check_win_at(board, index, player):
    """Return the full contiguous line (list of indices) if index wins for player, else None."""
    if not isinstance(index, (int, np.integer)) or isinstance(index, bool):
        return None
    index = int(index)
    if index < 0 or index >= 225 or player not in (1, 2):
        return None
    arr = np.asarray(board).reshape(-1)
    if arr[index] != player:
        return None
    bl = arr.tolist()
    ix = index % 15
    iy = index // 15
    for dx, dy in DIRECTIONS:
        before = []
        x = ix - dx
        y = iy - dy
        while 0 <= x < 15 and 0 <= y < 15 and bl[y * 15 + x] == player:
            before.append(y * 15 + x)
            x -= dx
            y -= dy
        line = before[::-1]
        line.append(index)
        x = ix + dx
        y = iy + dy
        while 0 <= x < 15 and 0 <= y < 15 and bl[y * 15 + x] == player:
            line.append(y * 15 + x)
            x += dx
            y += dy
        if len(line) >= 5:
            return line
    return None


def _would_win_py(bl, index, player):
    if not isinstance(index, int) or index < 0 or index >= 225 or player not in (1, 2):
        return False
    if bl[index] != 0:
        return False
    ix = index % 15
    iy = index // 15
    for dx, dy in DIRECTIONS:
        cnt = 1
        x = ix - dx
        y = iy - dy
        while 0 <= x < 15 and 0 <= y < 15 and bl[y * 15 + x] == player:
            cnt += 1
            x -= dx
            y -= dy
        x = ix + dx
        y = iy + dy
        while 0 <= x < 15 and 0 <= y < 15 and bl[y * 15 + x] == player:
            cnt += 1
            x += dx
            y += dy
        if cnt >= 5:
            return True
    return False


def would_win(board, index, player):
    if not isinstance(index, (int, np.integer)) or isinstance(index, bool):
        return False
    return _would_win_py(_board_list(board), int(index), player)


def get_immediate_wins(board, player):
    """Sorted ascending legal empty cells where player completes five in one move."""
    if player not in (1, 2):
        return []
    b = np.asarray(board, dtype=np.int32).reshape(-1)
    if b.size != CELL_COUNT:
        return []
    win_mask = np.zeros(CELL_COUNT, dtype=bool)
    for d in range(4):
        vals = np.where(_IMM_VALID[d], b[_IMM_IDX[d]], -1)
        is_p = vals == player
        for w in range(5):
            s0, s1, s2, s3 = _IMM_SLOTS[w]
            win_mask |= _IMM_WIN_VALID[d, w] & is_p[s0] & is_p[s1] & is_p[s2] & is_p[s3]
    win_mask &= (b == 0)
    return [int(i) for i in np.flatnonzero(win_mask).tolist()]


def get_candidates(board, radius=2):
    arr = np.asarray(board).reshape(-1)
    bl = arr.tolist()
    if not any(v != 0 for v in bl):
        return [CENTER_INDEX]
    r = int(math.floor(radius))
    marks = bytearray(CELL_COUNT)
    if r >= 0:
        for i, v in enumerate(bl):
            if v == 0:
                continue
            cx = i % 15
            cy = i // 15
            x0 = max(0, cx - r)
            x1 = min(14, cx + r)
            y0 = max(0, cy - r)
            y1 = min(14, cy + r)
            for y in range(y0, y1 + 1):
                base = y * 15
                for x in range(x0, x1 + 1):
                    idx = base + x
                    if bl[idx] == 0:
                        marks[idx] = 1
    cands = [i for i in range(CELL_COUNT) if marks[i] and bl[i] == 0]
    if not cands:
        return [i for i in range(CELL_COUNT) if bl[i] == 0]
    cands.sort(key=lambda i: (abs(i % 15 - 7) + abs(i // 15 - 7), i))
    return cands


def get_max_window_count(board, index, player, dx, dy, window_size=5):
    w = int(window_size) if isinstance(window_size, (int, np.integer)) and int(window_size) > 0 else 5
    if not isinstance(index, (int, np.integer)):
        return 0
    bl = _board_list(board)
    ix = int(index) % 15
    iy = int(index) // 15
    found_full = False
    best_full = 0
    best_partial = 0
    for start in range(-(w - 1), 1):
        full = True
        count = 0
        for k in range(w):
            step = start + k
            x = ix + step * dx
            y = iy + step * dy
            if not (0 <= x < 15 and 0 <= y < 15):
                full = False
                continue
            if step == 0 or bl[y * 15 + x] == player:
                count += 1
        if full:
            found_full = True
            if count > best_full:
                best_full = count
        elif count > best_partial:
            best_partial = count
    return best_full if found_full else best_partial


# ---------------------------------------------------------------------------
# Feature extraction (500-dim, exact layout of local11-v1)
# ---------------------------------------------------------------------------

def extract_features_batch(board, player, indices, last_move=-1):
    b = np.asarray(board, dtype=np.int32).reshape(-1)
    if b.size != CELL_COUNT:
        raise ValueError("board must have 225 elements")
    idx = np.asarray(indices, dtype=np.int64).reshape(-1)
    if idx.size == 0:
        return np.zeros((0, INPUT_SIZE), dtype=np.float32)
    if np.any(idx < 0) or np.any(idx >= CELL_COUNT):
        raise ValueError("candidate index out of range")
    player = int(player)
    opp = 3 - player
    k = idx.size
    out = np.empty((k, INPUT_SIZE), dtype=np.float32)

    cx = idx % 15
    cy = idx // 15

    pv = _PATCH_VALID[idx]
    pvals = np.where(pv, b[_PATCH_SAFE[idx]], -1)
    out[:, 0:121] = pvals == player
    out[:, 121:242] = pvals == opp
    out[:, 242:363] = ~pv
    if last_move is not None and int(last_move) >= 0:
        out[:, 363:484] = pv & (_PATCH_SAFE[idx] == int(last_move))
    else:
        out[:, 363:484] = 0.0

    out[:, 484] = np.count_nonzero(b) / 225.0
    out[:, 485] = 1.0 - (np.abs(cx - 7) + np.abs(cy - 7)) / 14.0

    nv = _NBR5_VALID[idx]
    v5 = np.where(nv, b[_NBR5_SAFE[idx]], -1)
    denom5 = _NBR5_DENOM[idx]
    out[:, 486] = (v5 == player).sum(axis=1) / denom5
    out[:, 487] = (v5 == opp).sum(axis=1) / denom5

    cols = _WINDOW_COLS
    for d, (dx, dy) in enumerate(DIRECTIONS):
        rinb = _RUN_VALID[d][idx]
        rvals = np.where(rinb, b[_RUN_SAFE[d][idx]], -1)

        left_run = np.cumprod(rvals[:, 13::-1] == player, axis=1).sum(axis=1)
        right_run = np.cumprod(rvals[:, 15:] == player, axis=1).sum(axis=1)
        count = left_run + 1 + right_run

        end_lx = cx - (left_run + 1) * dx
        end_ly = cy - (left_run + 1) * dy
        linb = (end_lx >= 0) & (end_lx < 15) & (end_ly >= 0) & (end_ly < 15)
        lflat = np.clip(end_ly * 15 + end_lx, 0, 224)
        lopen = linb & (b[lflat] == 0)

        end_rx = cx + (right_run + 1) * dx
        end_ry = cy + (right_run + 1) * dy
        rinb_end = (end_rx >= 0) & (end_rx < 15) & (end_ry >= 0) & (end_ry < 15)
        rflat_end = np.clip(end_ry * 15 + end_rx, 0, 224)
        ropen = rinb_end & (b[rflat_end] == 0)
        open_ends = lopen.astype(np.int64) + ropen.astype(np.int64)

        wvals = rvals[:, 10:19]  # t = -4..4
        w_inb = rinb[:, 10:19]
        win_inb = w_inb[:, cols]  # (K, 5, 5)
        win_hit = ((wvals[:, cols] == player) | _WINDOW_CENTER_MASK[None, :, :]) & win_inb
        counts = win_hit.sum(axis=2)
        full = win_inb.all(axis=2)
        best_full = np.where(full, counts, -1).max(axis=1)
        best_partial = np.maximum(np.where(full, -1, counts).max(axis=1), 0)
        wcount = np.where(full.any(axis=1), best_full, best_partial)

        out[:, 488 + d] = count / 9.0
        out[:, 492 + d] = open_ends / 2.0
        out[:, 496 + d] = wcount / 5.0

    return out


def extract_features(board, player, index, last_move=-1):
    return extract_features_batch(board, player, [index], last_move)[0]


# ---------------------------------------------------------------------------
# Teacher: shape score, double-threat bonus, urgency-aware distributions
# ---------------------------------------------------------------------------

def _scan_windows(buf):
    mask = 0
    best_p = 0
    for s in range(5):
        p = 0
        ep = -1
        blocked = False
        for j in range(s, s + 5):
            v = buf[j]
            if v == 2:
                blocked = True
                break
            if v == 1:
                p += 1
            else:
                ep = j
        if blocked:
            continue
        if p > best_p:
            best_p = p
        if p == 5:
            return -1
        if p == 4:
            mask |= 1 << ep
    return int(mask.bit_count()) | (best_p << 8)


def _direction_score(bl, ix, iy, player, dx, dy):
    buf = [0] * 9
    for i in range(9):
        off = i - 4
        if off == 0:
            buf[i] = 1
            continue
        x = ix + off * dx
        y = iy + off * dy
        if x < 0 or x >= 15 or y < 0 or y >= 15:
            buf[i] = 2
            continue
        v = bl[y * 15 + x]
        buf[i] = 1 if v == player else (0 if v == 0 else 2)

    code = _scan_windows(buf)
    if code == -1:
        return SCORE_FIVE
    win_points = code & 255
    best_p = (code >> 8) & 255
    if win_points >= 2:
        return SCORE_OPEN_FOUR
    if win_points == 1:
        return SCORE_RUSH_FOUR
    if best_p >= 3:
        for t in range(9):
            if buf[t] == 0:
                buf[t] = 1
                nxt = _scan_windows(buf)
                buf[t] = 0
                if nxt != -1 and (nxt & 255) >= 2:
                    return SCORE_OPEN_THREE
        return SCORE_RUSH_THREE

    l_run = 0
    for i in (3, 2, 1, 0):
        if buf[i] == 1:
            l_run += 1
        else:
            break
    r_run = 0
    for i in (5, 6, 7, 8):
        if buf[i] == 1:
            r_run += 1
        else:
            break
    left_pos = 3 - l_run
    right_pos = 5 + r_run
    left_open = 1 if (left_pos >= 0 and buf[left_pos] == 0) else 0
    right_open = 1 if (right_pos < 9 and buf[right_pos] == 0) else 0
    if best_p == 2:
        return 420 if (left_open + right_open) == 2 else 160
    return 30 if (left_open + right_open) > 0 else 5


def _move_shape_score_py(bl, index, player):
    p = 2 if player == 2 else 1
    opp = 3 - p
    ix = index % 15
    iy = index // 15
    attack_sum = 0
    defense_sum = 0
    open_four_count = 0
    rush_four_count = 0
    open_three_count = 0
    has_five = False
    for dx, dy in DIRECTIONS:
        atk = _direction_score(bl, ix, iy, p, dx, dy)
        attack_sum += atk
        if atk == SCORE_FIVE:
            has_five = True
        elif atk == SCORE_OPEN_FOUR:
            open_four_count += 1
        elif atk == SCORE_RUSH_FOUR:
            rush_four_count += 1
        elif atk == SCORE_OPEN_THREE:
            open_three_count += 1
        defense_sum += _direction_score(bl, ix, iy, opp, dx, dy)

    synergy = 0
    if not has_five and open_four_count == 0:
        if rush_four_count >= 2:
            synergy += 30000
        if open_three_count >= 2:
            synergy += 8000 * (open_three_count - 1)
        if rush_four_count >= 1 and open_three_count >= 1:
            synergy += 8000

    center_pref = (28 - (abs(ix - 7) + abs(iy - 7))) * 0.5
    total = attack_sum + synergy + DEFENSE_WEIGHT * defense_sum + center_pref
    return float(total) if math.isfinite(total) and total >= 0.0 else 0.0


def move_shape_score(board, index, player):
    if not isinstance(index, (int, np.integer)) or not (0 <= int(index) < 225):
        return 0.0
    return _move_shape_score_py(_board_list(board), int(index), int(player))


def _count_threat_wins_py(bl, index, player, limit=2):
    """Immediate winning points for player after placing at `index` (early exit).

    Every newly created winning 5-window must contain `index`.  In a 9-cell line
    buffer centered at `index` (index 4 = placed stone, 1 = own, 0 = empty,
    2 = opponent/OOB), all 5 windows of width 5 contain cell 4.  A window gives an
    immediate win iff it has four 1s and one 0 (and no 2).  Returns count capped
    at `limit` (exact count when limit >= number of winning points).
    """
    ix = index % 15
    iy = index // 15
    wins = set()
    for dx, dy in DIRECTIONS:
        buf = [0] * 9
        for i in range(9):
            off = i - 4
            if off == 0:
                buf[i] = 1
                continue
            x = ix + off * dx
            y = iy + off * dy
            if x < 0 or x >= 15 or y < 0 or y >= 15:
                buf[i] = 2
            else:
                v = bl[y * 15 + x]
                buf[i] = 1 if v == player else (0 if v == 0 else 2)
        for s in range(5):
            p = 0
            z = -1
            ok = True
            for j in range(s, s + 5):
                v = buf[j]
                if v == 2:
                    ok = False
                    break
                if v == 0:
                    z = j
                else:
                    p += 1
            if ok and p == 4 and z >= 0:
                step = z - 4
                jpos = (iy + step * dy) * 15 + (ix + step * dx)
                wins.add(jpos)
                if len(wins) >= limit:
                    return len(wins)
    return len(wins)


def _compute_shape_scores(board, player, cand_indices, threat_bonus=True):
    bl = _board_list(board)
    scores = np.empty(len(cand_indices), dtype=np.float64)
    for i, c in enumerate(cand_indices):
        c = int(c)
        s = _move_shape_score_py(bl, c, player)
        if threat_bonus and s > 0.0 and bl[c] == 0:
            if _count_threat_wins_py(bl, c, player, limit=2) >= 2:
                s += DOUBLE_THREAT_BONUS
        scores[i] = s
    return scores


def select_candidate_subset(board, player, k=12, last_move=-1, rng=None, own_wins=None, opp_wins=None):
    """Select up to K distinct legal candidates on the ORIGINAL board.

    Guarantees urgent points first (unless urgent count > k, own wins prioritized),
    mixes top teacher-scored local candidates and diverse random legal empties.
    """
    if rng is None:
        rng = np.random.default_rng(0)
    arr = np.asarray(board).reshape(-1)
    empties = [int(i) for i in np.flatnonzero(arr == 0).tolist()]
    k_eff = min(max(0, int(k)), len(empties))
    if k_eff == 0:
        return []
    if own_wins is None:
        own_wins = get_immediate_wins(arr, player)
    if opp_wins is None:
        opp_wins = get_immediate_wins(arr, 3 - int(player))

    chosen = []
    chosen_set = set()

    def _add(pos):
        c = int(pos)
        if c not in chosen_set and arr[c] == 0 and len(chosen) < k_eff:
            chosen.append(c)
            chosen_set.add(c)

    # Own immediate wins first, then opponent immediate wins (must-block).
    for u in own_wins:
        _add(u)
        if len(chosen) >= k_eff:
            return chosen
    for u in opp_wins:
        _add(u)
        if len(chosen) >= k_eff:
            return chosen

    local = get_candidates(arr, radius=2)
    if not local:
        local = list(empties)
    max_pool = 32
    if len(local) > max_pool:
        head = local[:12]
        tail_idx = rng.choice(len(local) - 12, size=max_pool - 12, replace=False)
        pool = head + [local[12 + int(i)] for i in tail_idx]
    else:
        pool = list(local)
    # Make sure neighbors of last_move are represented for local diversity.
    if last_move is not None and int(last_move) >= 0:
        lx = int(last_move) % 15
        ly = int(last_move) // 15
        for c in local:
            if len(pool) >= max_pool + 10:
                break
            if max(abs(c % 15 - lx), abs(c // 15 - ly)) <= 1 and c not in pool:
                pool.append(c)

    scores = _compute_shape_scores(arr, player, pool, threat_bonus=False)
    ranked = [pool[i] for i in np.argsort(-scores, kind="stable").tolist()]

    remaining = k_eff - len(chosen)
    if remaining > 0 and ranked:
        n_top = min(remaining, max(1, int(math.ceil(remaining * 0.55))))
        added = 0
        for c in ranked:
            if added >= n_top or len(chosen) >= k_eff:
                break
            if c not in chosen_set:
                _add(c)
                added += 1

    pool_left = [c for c in pool if c not in chosen_set]
    global_left = [c for c in empties if c not in chosen_set]
    rng.shuffle(pool_left)
    rng.shuffle(global_left)
    pi = 0
    gi = 0
    toggle = 0
    while len(chosen) < k_eff and (pi < len(pool_left) or gi < len(global_left)):
        prefer_local = (toggle % 2 == 0)
        toggle += 1
        if prefer_local and pi < len(pool_left):
            _add(pool_left[pi])
            pi += 1
        elif (not prefer_local) and gi < len(global_left):
            _add(global_left[gi])
            gi += 1
        elif pi < len(pool_left):
            _add(pool_left[pi])
            pi += 1
        elif gi < len(global_left):
            _add(global_left[gi])
            gi += 1

    return chosen[:k_eff]


def teacher_distribution(board, player, candidates, last_move=-1, rng=None,
                         own_wins=None, opp_wins=None, scores=None):
    """Target probability distribution aligned 1-to-1 with `candidates`."""
    cands = [int(c) for c in candidates]
    m = len(cands)
    if m == 0:
        return np.zeros(0, dtype=np.float64)
    if own_wins is None:
        own_wins = get_immediate_wins(board, player)
    if own_wins:
        ws = set(int(u) for u in own_wins)
        mask = np.array([c in ws for c in cands], dtype=np.float64)
        total = mask.sum()
        if total > 0:
            return mask / total
        return np.full(m, 1.0 / m, dtype=np.float64)

    if opp_wins is None:
        opp_wins = get_immediate_wins(board, 3 - int(player))
    if opp_wins:
        ws = set(int(u) for u in opp_wins)
        mask = np.array([c in ws for c in cands], dtype=np.float64)
        total = mask.sum()
        if total > 0:
            return mask / total
        return np.full(m, 1.0 / m, dtype=np.float64)

    if scores is None:
        scores = _compute_shape_scores(board, player, cands, threat_bonus=True)
    s = np.asarray(scores, dtype=np.float64)
    u = np.log1p(np.maximum(s, 0.0))
    z = (u - np.max(u)) / TEACHER_TEMPERATURE
    e = np.exp(z)
    p = e / e.sum()
    p = (1.0 - TEACHER_UNIFORM_MIX) * p + TEACHER_UNIFORM_MIX / m
    return p


# ---------------------------------------------------------------------------
# Model, loss, backprop, Adam
# ---------------------------------------------------------------------------

def init_params(seed=20261224):
    rng = seed if isinstance(seed, np.random.Generator) else np.random.default_rng(seed)
    params = {
        "W1": rng.normal(0.0, math.sqrt(2.0 / 500.0), size=(HIDDEN1, INPUT_SIZE)).astype(np.float32),
        "b1": np.zeros(HIDDEN1, dtype=np.float32),
        "W2": rng.normal(0.0, math.sqrt(2.0 / HIDDEN1), size=(HIDDEN2, HIDDEN1)).astype(np.float32),
        "b2": np.zeros(HIDDEN2, dtype=np.float32),
        "W3": rng.normal(0.0, math.sqrt(1.0 / HIDDEN2), size=(1, HIDDEN2)).astype(np.float32),
        "b3": np.zeros(1, dtype=np.float32),
    }
    return params


def forward_logits(model, X):
    """Forward pass for either float params dict or dequantized layer list.

    Input shape (..., 500) -> output shape (...) (e.g. (B,K,500) -> (B,K),
    (N,500) -> (N,)).
    """
    if isinstance(model, tuple) and len(model) == 2 and isinstance(model[0], list):
        model = model[0]
    arr = np.asarray(X, dtype=np.float32)
    orig_shape = arr.shape[:-1]
    xf = np.ascontiguousarray(arr.reshape(-1, arr.shape[-1]), dtype=np.float32)
    if isinstance(model, dict) and "W1" in model:
        z1 = xf @ model["W1"].T + model["b1"]
        a1 = np.maximum(z1, 0.0)
        z2 = a1 @ model["W2"].T + model["b2"]
        a2 = np.maximum(z2, 0.0)
        out = a2 @ model["W3"].T + model["b3"]
    else:
        layers = model["layers"] if isinstance(model, dict) and "layers" in model else model
        h = xf
        for i, layer in enumerate(layers):
            W = layer.get("W", layer.get("weight"))
            b = layer.get("b", layer.get("bias"))
            h = h @ W.T + b
            if i < len(layers) - 1:
                h = np.maximum(h, 0.0)
        out = h
    if orig_shape == ():
        return out.reshape(-1)
    return out.reshape(orig_shape)


def loss_and_gradients(params, X, target, l2=1e-5):
    """Softmax cross-entropy across K candidates + l2 * sum(W^2).

    Returns (loss, grads). Uses float64 intermediates for accurate gradients.
    """
    arr_x = np.asarray(X, dtype=np.float64)
    if arr_x.ndim == 3:
        B, K = arr_x.shape[0], arr_x.shape[1]
    elif arr_x.ndim == 2:
        B = arr_x.shape[0]
        K = int(np.asarray(target).shape[1])
    else:
        raise ValueError("X must be (B,K,500) or (N,500)")
    tgt = np.asarray(target, dtype=np.float64).reshape(B, K)
    xf = arr_x.reshape(B * K, INPUT_SIZE)

    W1 = params["W1"].astype(np.float64)
    b1 = params["b1"].astype(np.float64)
    W2 = params["W2"].astype(np.float64)
    b2 = params["b2"].astype(np.float64)
    W3 = params["W3"].astype(np.float64)
    b3 = params["b3"].astype(np.float64)

    z1 = xf @ W1.T + b1
    a1 = np.maximum(z1, 0.0)
    z2 = a1 @ W2.T + b2
    a2 = np.maximum(z2, 0.0)
    logits = (a2 @ W3.T + b3).reshape(B, K)

    zmax = logits.max(axis=1, keepdims=True)
    expz = np.exp(logits - zmax)
    sumexp = expz.sum(axis=1, keepdims=True)
    log_probs = (logits - zmax) - np.log(sumexp)
    probs = expz / sumexp

    ce = float(-np.mean(np.sum(tgt * log_probs, axis=1)))
    reg = float(l2) * float(np.sum(W1 * W1) + np.sum(W2 * W2) + np.sum(W3 * W3))
    loss = ce + reg

    dlogits = ((probs - tgt) / B).reshape(B * K, 1)
    dW3 = dlogits.T @ a2 + (2.0 * float(l2)) * W3
    db3 = dlogits.sum(axis=0)
    da2 = dlogits @ W3
    dz2 = da2 * (z2 > 0.0)
    dW2 = dz2.T @ a1 + (2.0 * float(l2)) * W2
    db2 = dz2.sum(axis=0)
    da1 = dz2 @ W2
    dz1 = da1 * (z1 > 0.0)
    dW1 = dz1.T @ xf + (2.0 * float(l2)) * W1
    db1 = dz1.sum(axis=0)

    grads = {"W1": dW1, "b1": db1, "W2": dW2, "b2": db2, "W3": dW3, "b3": db3}
    return float(loss), grads


def clip_gradients(grads, max_norm=5.0):
    total = math.sqrt(sum(float(np.sum(np.asarray(g, dtype=np.float64) ** 2)) for g in grads.values()))
    if max_norm is not None and total > max_norm and total > 0.0:
        scale = max_norm / (total + 1e-12)
        return {k: (np.asarray(g, dtype=np.float64) * scale) for k, g in grads.items()}, total
    return grads, total


class AdamOptimizer:
    def __init__(self, params, learning_rate=0.003, beta1=0.9, beta2=0.999, eps=1e-8, clip_norm=5.0):
        self.params = params
        self.learning_rate = float(learning_rate)
        self.beta1 = float(beta1)
        self.beta2 = float(beta2)
        self.eps = float(eps)
        self.clip_norm = clip_norm
        self.t = 0
        self.m = {k: np.zeros_like(v, dtype=np.float64) for k, v in params.items()}
        self.v = {k: np.zeros_like(v, dtype=np.float64) for k, v in params.items()}

    def step(self, grads, learning_rate=None):
        g, _ = clip_gradients(grads, self.clip_norm)
        g = {k: np.asarray(v, dtype=np.float64) for k, v in g.items()}
        self.t += 1
        lr = self.learning_rate if learning_rate is None else float(learning_rate)
        bc1 = 1.0 - self.beta1 ** self.t
        bc2 = 1.0 - self.beta2 ** self.t
        for k in self.params:
            self.m[k] = self.beta1 * self.m[k] + (1.0 - self.beta1) * g[k]
            self.v[k] = self.beta2 * self.v[k] + (1.0 - self.beta2) * (g[k] * g[k])
            mh = self.m[k] / bc1
            vh = self.v[k] / bc2
            upd = lr * mh / (np.sqrt(vh) + self.eps)
            self.params[k] -= upd.astype(self.params[k].dtype)


def classification_metrics(logits, target):
    lg = np.asarray(logits)
    tg = np.asarray(target)
    if lg.ndim != 2:
        lg = lg.reshape(lg.shape[0], -1)
    if tg.ndim != 2:
        tg = tg.reshape(tg.shape[0], -1)
    pred = np.argmax(lg, axis=1)
    best = np.argmax(tg, axis=1)
    top1 = float(np.mean(pred == best))
    kk = min(3, lg.shape[1])
    topk = np.argsort(-lg, axis=1, kind="stable")[:, :kk]
    top3 = float(np.mean(np.any(topk == best[:, None], axis=1)))
    return top1, top3


def evaluate_model_loss(model, X, Y, l2=1e-5, chunk_positions=256):
    """Exact mean CE + L2 over dataset plus Top-1 / Top-3 accuracy (chunked)."""
    n = X.shape[0]
    if n == 0:
        return 0.0, 0.0, 0.0
    ce_sum = 0.0
    top1_hits = 0
    top3_hits = 0
    for start in range(0, n, chunk_positions):
        xc = X[start:start + chunk_positions]
        yc = np.asarray(Y[start:start + chunk_positions], dtype=np.float64)
        logits = np.asarray(forward_logits(model, xc), dtype=np.float64)
        z = logits - logits.max(axis=1, keepdims=True)
        e = np.exp(z)
        log_probs = z - np.log(e.sum(axis=1, keepdims=True))
        ce_sum += float(-np.sum(np.sum(yc * log_probs, axis=1)))
        pred = np.argmax(logits, axis=1)
        best = np.argmax(yc, axis=1)
        top1_hits += int(np.sum(pred == best))
        kk = min(3, logits.shape[1])
        topk = np.argsort(-logits, axis=1, kind="stable")[:, :kk]
        top3_hits += int(np.sum(np.any(topk == best[:, None], axis=1)))
    reg = 0.0
    if isinstance(model, dict) and "W1" in model and l2:
        reg = float(l2) * sum(float(np.sum(np.asarray(model[k], dtype=np.float64) ** 2)) for k in ("W1", "W2", "W3"))
    return ce_sum / n + reg, top1_hits / n, top3_hits / n


# ---------------------------------------------------------------------------
# Data generation: Phase A (teacher) and Phase B (DAgger model play)
# ---------------------------------------------------------------------------

def _softmax_1d(values, temperature=1.0):
    v = np.asarray(values, dtype=np.float64) / max(float(temperature), 1e-6)
    v = v - np.max(v)
    e = np.exp(v)
    s = e.sum()
    return e / s


def _opening_move(board, rng):
    empties = [i for i in _CENTER_POOL if board[i] == 0]
    if not empties:
        empties = [int(i) for i in np.flatnonzero(np.asarray(board).reshape(-1) == 0).tolist()]
    return int(empties[int(rng.integers(len(empties)))])


def generate_positions(target_positions, k, max_moves, mode, params, rng, start_game_id=1, label="data"):
    """Collect non-terminal positions with teacher targets.

    mode == 'teacher': behavior from teacher distribution (temperature + eps 0.12),
    with mandatory immediate win / immediate block protection.
    mode == 'model': DAgger behavior from current model softmax (temperature + eps 0.12),
    with the same immediate win / block protection.
    Returns dict with X (N,K,500) float32, Y (N,K) float32, gameIds, nextGameId, stats.
    """
    target_positions = max(0, int(target_positions))
    k = max(1, int(k))
    max_moves = max(1, int(max_moves))
    X = np.empty((target_positions, k, INPUT_SIZE), dtype=np.float32)
    Y = np.empty((target_positions, k), dtype=np.float32)
    game_ids = np.empty(target_positions, dtype=np.int64)

    collected = 0
    game_id = int(start_game_id)
    games_played = 0
    wins_black = 0
    wins_white = 0
    truncated = 0
    moves_sum = 0
    recorded_urgent = 0
    recorded_block = 0
    eps_explore = 0.12

    t_start = time.perf_counter()
    while collected < target_positions:
        board = np.zeros(CELL_COUNT, dtype=np.int8)
        player = 1
        last_move = -1
        move_num = 0
        opening_moves = int(rng.integers(0, 5))  # 0..4 random center opening moves
        this_game_id = game_id
        game_id += 1

        while move_num < max_moves:
            own_wins = get_immediate_wins(board, player)
            opp_wins = get_immediate_wins(board, 3 - player) if not own_wins else []

            do_record = collected < target_positions
            if do_record:
                cands = select_candidate_subset(
                    board, player, k=k, last_move=last_move, rng=rng,
                    own_wins=own_wins, opp_wins=opp_wins,
                )
                if len(cands) < k:
                    # Only possible on an almost full board; skip recording.
                    do_record = False

            if do_record:
                sym = int(rng.integers(0, 8))
                b_t, cands_t, last_move_t = d4_transform(board, sym, last_move=last_move, indices=cands)
                own_wins_t = [d4_index(w, sym) for w in own_wins]
                opp_wins_t = [d4_index(w, sym) for w in opp_wins]
                target = teacher_distribution(
                    b_t, player, cands_t, last_move=last_move_t, rng=rng,
                    own_wins=own_wins_t, opp_wins=opp_wins_t,
                )
                feats = extract_features_batch(b_t, player, cands_t, last_move_t)
                X[collected] = feats
                Y[collected] = target.astype(np.float32)
                game_ids[collected] = this_game_id
                collected += 1
                if own_wins:
                    recorded_urgent += 1
                elif opp_wins:
                    recorded_block += 1
                model_logits = forward_logits(params, feats) if mode == "model" else None
            else:
                cands = []
                model_logits = None

            # Choose behavior action on ORIGINAL board (cands aligned with target / feats rows).
            action = -1
            if own_wins:
                own_set = set(own_wins)
                allowed = [j for j, c in enumerate(cands) if c in own_set] if do_record else []
                if allowed:
                    if mode == "model":
                        w = _softmax_1d([model_logits[j] for j in allowed], 1.0)
                    else:
                        w = np.asarray([float(target[j]) for j in allowed], dtype=np.float64)
                        w = w / w.sum()
                    j_pick = int(rng.choice(allowed, p=w))
                    action = cands[j_pick]
                else:
                    action = int(own_wins[int(rng.integers(len(own_wins)))])
            elif opp_wins:
                opp_set = set(opp_wins)
                allowed = [j for j, c in enumerate(cands) if c in opp_set] if do_record else []
                if allowed:
                    if mode == "model":
                        w = _softmax_1d([model_logits[j] for j in allowed], 1.0)
                    else:
                        w = np.asarray([float(target[j]) for j in allowed], dtype=np.float64)
                        w = w / w.sum()
                    j_pick = int(rng.choice(allowed, p=w))
                    action = cands[j_pick]
                else:
                    action = int(opp_wins[int(rng.integers(len(opp_wins)))])
            else:
                if not do_record:
                    # Fallback without recorded subset (rare near-full board only).
                    local = get_candidates(board, radius=2)
                    action = int(local[int(rng.integers(min(len(local), max(k, 8))))])
                elif move_num < opening_moves:
                    action = _opening_move(board, rng)
                else:
                    if mode == "model":
                        q = _softmax_1d(model_logits, temperature=1.0)
                    else:
                        # Temperature on teacher distribution (temperature 0.8 sharpens log-probs slightly).
                        q = _softmax_1d(np.log(np.maximum(np.asarray(target, dtype=np.float64), 1e-12)), temperature=0.8)
                    n_c = len(cands)
                    p_beh = (1.0 - eps_explore) * q + eps_explore / n_c
                    p_beh = p_beh / p_beh.sum()
                    action = int(cands[int(rng.choice(n_c, p=p_beh))])

            board[action] = player
            win_line = check_win_at(board, action, player)
            move_num += 1
            last_move = action
            if win_line is not None:
                if player == 1:
                    wins_black += 1
                else:
                    wins_white += 1
                break
            if move_num >= max_moves or int(np.count_nonzero(board)) >= CELL_COUNT:
                truncated += 1
                break
            player = 3 - player

        games_played += 1
        moves_sum += move_num
        if label and games_played % 100 == 0 and collected < target_positions:
            print(f"  [{label}] collected {collected}/{target_positions} positions across {games_played} games "
                  f"({time.perf_counter() - t_start:.1f}s)", flush=True)

    elapsed = time.perf_counter() - t_start
    stats = {
        "positions": int(collected),
        "games": int(games_played),
        "winsBlack": int(wins_black),
        "winsWhite": int(wins_white),
        "truncatedOrDraw": int(truncated),
        "avgGameMoves": float(moves_sum / max(1, games_played)),
        "urgentPositions": int(recorded_urgent),
        "blockPositions": int(recorded_block),
        "seconds": float(elapsed),
        "gameIdMin": int(game_ids.min()) if collected else int(start_game_id),
        "gameIdMax": int(game_ids.max()) if collected else int(start_game_id - 1),
    }
    return {
        "X": X,
        "Y": Y,
        "gameIds": game_ids,
        "nextGameId": game_id,
        "stats": stats,
    }


# ---------------------------------------------------------------------------
# Tactical evaluation sets & AI policies
# ---------------------------------------------------------------------------

def _synthetic_tactical_position(rng, own_threat=True):
    player = int(rng.choice([1, 2]))
    opp = 3 - player
    tp = player if own_threat else opp
    patterns = ((0, 1, 2, 3), (0, 1, 2, 4), (0, 1, 3, 4), (0, 2, 3, 4))
    for _ in range(40):
        board = np.zeros(CELL_COUNT, dtype=np.int8)
        dx, dy = DIRECTIONS[int(rng.integers(0, 4))]
        pat = patterns[int(rng.integers(0, len(patterns)))]
        ox = int(rng.integers(0, 15))
        oy = int(rng.integers(0, 15))
        coords = [(ox + p * dx, oy + p * dy) for p in pat]
        if not all(0 <= x < 15 and 0 <= y < 15 for x, y in coords):
            continue
        for x, y in coords:
            board[y * 15 + x] = tp

        n_clutter = int(rng.integers(0, 28))
        last_move = coords[-1][1] * 15 + coords[-1][0]
        placed_any = False
        for _c in range(n_clutter):
            cell = int(rng.integers(0, CELL_COUNT))
            if board[cell] != 0:
                continue
            pl = opp if (not placed_any or rng.random() < 0.5) else tp
            # Bias some clutter to be opponent stones near pattern (realistic blocks).
            board[cell] = pl
            if check_win_at(board, cell, pl) is not None:
                board[cell] = 0
                continue
            placed_any = True
            if pl == opp:
                last_move = cell

        own_wins = get_immediate_wins(board, player)
        opp_wins = get_immediate_wins(board, opp)
        if own_threat and own_wins:
            return board, player, int(last_move)
        if (not own_threat) and (not own_wins) and opp_wins:
            return board, player, int(last_move)
    return None


def build_tactical_eval_sets(seed, urgent_target=200, block_target=100):
    """Independent-seed tactical validation positions (self-play + synthetic)."""
    rng = np.random.default_rng(seed)
    urgent_cases = []
    block_cases = []
    urgent_sources = {"selfPlay": 0, "synthetic": 0}
    block_sources = {"selfPlay": 0, "synthetic": 0}

    # Fast tactical self-play (cheap line-run moves, win/block protection) on independent seed.
    sp_urgent_goal = min(urgent_target, 60)
    sp_block_goal = min(block_target, 50)
    max_games = 75
    games = 0
    for _ in range(max_games):
        if len(urgent_cases) >= sp_urgent_goal and len(block_cases) >= sp_block_goal:
            break
        games += 1
        board = np.zeros(CELL_COUNT, dtype=np.int8)
        player = 1
        last_move = -1
        for mv in range(min(80, CELL_COUNT)):
            own_wins = get_immediate_wins(board, player)
            opp_wins = get_immediate_wins(board, 3 - player)
            if own_wins and len(urgent_cases) < sp_urgent_goal:
                urgent_cases.append((board.copy(), int(player), int(last_move)))
                urgent_sources["selfPlay"] += 1
            elif (not own_wins) and opp_wins and len(block_cases) < sp_block_goal and rng.random() < 0.6:
                block_cases.append((board.copy(), int(player), int(last_move)))
                block_sources["selfPlay"] += 1

            if own_wins:
                action = int(own_wins[int(rng.integers(len(own_wins)))])
            elif opp_wins:
                action = int(opp_wins[int(rng.integers(len(opp_wins)))])
            else:
                local = get_candidates(board, radius=2)
                pool = local[:12] if len(local) <= 8 else [local[int(i)] for i in rng.choice(len(local), 8, replace=False)]
                bl = board.tolist()
                scores = []
                for c in pool:
                    cx = c % 15
                    cy = c // 15
                    sc = 0.0
                    for dx, dy in DIRECTIONS:
                        _, _, cnt, oe = _inspect_py(bl, cx, cy, player, dx, dy)
                        sc += cnt * cnt * cnt + 3.0 * oe * cnt
                    scores.append(sc)
                if rng.random() < 0.25:
                    action = int(pool[int(rng.integers(len(pool)))])
                else:
                    action = int(pool[int(np.argmax(scores))])

            board[action] = player
            last_move = action
            if check_win_at(board, action, player) is not None:
                break
            if mv + 1 >= 80 or int(np.count_nonzero(board)) >= CELL_COUNT:
                break
            player = 3 - player

    while len(urgent_cases) < urgent_target:
        pos = _synthetic_tactical_position(rng, own_threat=True)
        if pos is None:
            break
        urgent_cases.append(pos)
        urgent_sources["synthetic"] += 1
    while len(block_cases) < block_target:
        pos = _synthetic_tactical_position(rng, own_threat=False)
        if pos is None:
            break
        block_cases.append(pos)
        block_sources["synthetic"] += 1

    return urgent_cases, block_cases, {
        "gamesSimulated": games,
        "urgentCases": len(urgent_cases),
        "mustBlockCases": len(block_cases),
        "urgentSources": urgent_sources,
        "mustBlockSources": block_sources,
    }


def _sample_from_logits(logits, rng, temperature=0.8):
    lg = np.asarray(logits, dtype=np.float64).reshape(-1)
    if temperature is None or temperature <= 0:
        return int(np.argmax(lg))
    p = _softmax_1d(lg, temperature=temperature)
    p = p / p.sum()
    return int(rng.choice(len(lg), p=p))


def select_ai_move(model, board, player, last_move=-1, k=12, protect=True, rng=None, temperature=0.8):
    """Model policy with optional immediate win / block protection."""
    if rng is None:
        rng = np.random.default_rng(0)
    arr = np.asarray(board, dtype=np.int8).reshape(-1)
    if protect:
        own_wins = get_immediate_wins(arr, player)
        if own_wins:
            lg = forward_logits(model, extract_features_batch(arr, player, own_wins, last_move))
            pick = _sample_from_logits(lg, rng, temperature=temperature)
            return int(own_wins[pick])
        opp_wins = get_immediate_wins(arr, 3 - player)
        if opp_wins:
            lg = forward_logits(model, extract_features_batch(arr, player, opp_wins, last_move))
            pick = _sample_from_logits(lg, rng, temperature=temperature)
            return int(opp_wins[pick])

    local = get_candidates(arr, radius=2)
    if not local:
        empties = [int(i) for i in np.flatnonzero(arr == 0).tolist()]
        return int(empties[int(rng.integers(len(empties)))]) if empties else 0
    pool_limit = max(16, int(k) * 3)
    if len(local) > pool_limit:
        head = local[: pool_limit // 2]
        tail = rng.choice(len(local), size=pool_limit - pool_limit // 2, replace=False)
        pool = list(dict.fromkeys(head + [local[int(i)] for i in tail]))
    else:
        pool = local
    lg = forward_logits(model, extract_features_batch(arr, player, pool, last_move))
    pick = _sample_from_logits(lg, rng, temperature=temperature)
    return int(pool[pick])


def select_heuristic_move(board, player, last_move=-1, rng=None):
    """Simple heuristic AI with win/block protection (no lookahead search)."""
    if rng is None:
        rng = np.random.default_rng(0)
    arr = np.asarray(board, dtype=np.int8).reshape(-1)
    own_wins = get_immediate_wins(arr, player)
    if own_wins:
        return int(own_wins[int(rng.integers(len(own_wins)))])
    opp_wins = get_immediate_wins(arr, 3 - player)
    if opp_wins:
        return int(opp_wins[int(rng.integers(len(opp_wins)))])
    local = get_candidates(arr, radius=2)
    pool = local[:24]
    if len(local) > 24:
        extra = rng.choice(len(local), size=12, replace=False)
        pool = list(dict.fromkeys(pool + [local[int(i)] for i in extra]))
    scores = _compute_shape_scores(arr, player, pool, threat_bonus=False)
    best = np.flatnonzero(scores >= scores.max() - 1e-9)
    return int(pool[int(best[int(rng.integers(len(best)))])])


def play_evaluation_games(model_a, model_b, num_games, max_moves=90, k=12, rng=None,
                          temperature=0.8, b_is_heuristic=False):
    """Play model_a (or heuristic opponent) with alternating colors.

    model_b may be params/dequant layers, or when b_is_heuristic=True model_b is ignored.
    Returns win/loss/draw from model_a's perspective.
    """
    if rng is None:
        rng = np.random.default_rng(12345)
    num_games = max(0, int(num_games))
    wins = losses = draws = 0
    a_wins_black = 0
    a_wins_white = 0
    moves_list = []
    for g in range(num_games):
        a_black = (g % 2 == 0)
        board = np.zeros(CELL_COUNT, dtype=np.int8)
        player = 1
        last_move = -1
        moves = 0
        winner = 0
        while moves < max_moves:
            is_a_turn = (player == 1) == a_black
            if is_a_turn:
                action = select_ai_move(
                    model_a, board, player, last_move=last_move, k=k,
                    protect=True, rng=rng, temperature=temperature,
                )
            else:
                if b_is_heuristic:
                    action = select_heuristic_move(board, player, last_move=last_move, rng=rng)
                else:
                    action = select_ai_move(
                        model_b, board, player, last_move=last_move, k=k,
                        protect=True, rng=rng, temperature=temperature,
                    )
            board[action] = player
            moves += 1
            if check_win_at(board, action, player) is not None:
                winner = player
                break
            if int(np.count_nonzero(board)) >= CELL_COUNT:
                break
            last_move = action
            player = 3 - player
        moves_list.append(moves)
        if winner == 0:
            draws += 1
        elif (winner == 1) == a_black:
            wins += 1
            if a_black:
                a_wins_black += 1
            else:
                a_wins_white += 1
        else:
            losses += 1
    return {
        "wins": int(wins),
        "losses": int(losses),
        "draws": int(draws),
        "games": int(num_games),
        "winRate": float(wins / num_games) if num_games else None,
        "nonLossRate": float((wins + draws) / num_games) if num_games else None,
        "modelWinsAsBlack": int(a_wins_black),
        "modelWinsAsWhite": int(a_wins_white),
        "avgMoves": float(np.mean(moves_list)) if moves_list else 0.0,
        "maxMoves": int(max_moves),
        "protection": "immediate-win/block",
        "temperature": float(temperature),
    }


def evaluate_tactics(model, urgent_cases, block_cases, k=12):
    raw_win_hits = 0
    protected_win_hits = 0
    for board, player, last_move in urgent_cases:
        arr = np.asarray(board, dtype=np.int8).reshape(-1)
        own_wins = set(get_immediate_wins(arr, player))
        empties = np.flatnonzero(arr == 0).astype(np.int64)
        # Raw model: argmax over ALL legal empty points, NO protection.
        raw_logits = forward_logits(model, extract_features_batch(arr, player, empties, last_move))
        raw_choice = int(empties[int(np.argmax(raw_logits))])
        if raw_choice in own_wins:
            raw_win_hits += 1
        # Full AI: model + immediate win protection.
        ai_move = select_ai_move(model, arr, player, last_move=last_move, k=k, protect=True, temperature=0.0)
        if ai_move in own_wins and _would_win_py(arr.tolist(), ai_move, player):
            protected_win_hits += 1

    raw_block_hits = 0
    protected_block_pass = 0
    raw_block_pass = 0
    protected_block_selected = 0
    single_threat_cases = 0
    single_threat_pass = 0
    for board, player, last_move in block_cases:
        arr = np.asarray(board, dtype=np.int8).reshape(-1)
        opp = 3 - player
        opp_wins = set(get_immediate_wins(arr, opp))
        empties = np.flatnonzero(arr == 0).astype(np.int64)
        raw_logits = forward_logits(model, extract_features_batch(arr, player, empties, last_move))
        raw_choice = int(empties[int(np.argmax(raw_logits))])
        if raw_choice in opp_wins:
            raw_block_hits += 1
        after_raw = arr.copy()
        after_raw[raw_choice] = player
        if not get_immediate_wins(after_raw, opp):
            raw_block_pass += 1

        ai_move = select_ai_move(model, arr, player, last_move=last_move, k=k, protect=True, temperature=0.0)
        after_ai = arr.copy()
        after_ai[ai_move] = player
        # Tactical pass for block: blocks one threat point and eliminates opponent's immediate wins.
        if ai_move in opp_wins:
            protected_block_selected += 1
        if (ai_move in opp_wins) and (not get_immediate_wins(after_ai, opp)):
            protected_block_pass += 1
        if len(opp_wins) == 1:
            single_threat_cases += 1
            if (ai_move in opp_wins) and (not get_immediate_wins(after_ai, opp)):
                single_threat_pass += 1

    nu = len(urgent_cases)
    nb = len(block_cases)
    return {
        "urgentCases": int(nu),
        "rawImmediateWinRecall": float(raw_win_hits / nu) if nu else None,
        "protectedTacticalPassRate": float(protected_win_hits / nu) if nu else None,
        "mustBlockCases": int(nb),
        "rawMustBlockHitRate": float(raw_block_hits / nb) if nb else None,
        "rawMustBlockPassRate": float(raw_block_pass / nb) if nb else None,
        # 旧口径：对手有多个独立一手胜点（如活四）时，堵一个仍漏另一个，不可能100%消除全部威胁。
        "protectedMustBlockPassRate": float(protected_block_pass / nb) if nb else None,
        "protectedBlockSelectionRate": float(protected_block_selected / nb) if nb else None,
        "singleThreatBlockCases": int(single_threat_cases),
        "protectedSingleThreatBlockPassRate": float(single_threat_pass / single_threat_cases) if single_threat_cases else None,
    }


# ---------------------------------------------------------------------------
# INT8 per-output-row quantization and GML1 binary serialization
# ---------------------------------------------------------------------------

def quantize_layer(W):
    Wf = np.asarray(W, dtype=np.float32)
    row_max = np.max(np.abs(Wf), axis=1)
    scales = np.where(row_max > 0.0, row_max / 127.0, 1.0).astype(np.float32)
    q = np.clip(np.round(Wf / scales[:, None]), -127, 127).astype(np.int8)
    return q, scales


def dequantize_layer(q, scales):
    return q.astype(np.float32) * np.asarray(scales, dtype=np.float32)[:, None]


def pack_model_binary(params, metadata=None):
    layers_meta = []
    payload = bytearray()
    specs = (
        ("fc1", "W1", "b1", 500, 64),
        ("fc2", "W2", "b2", 64, 64),
        ("fc3", "W3", "b3", 64, 1),
    )
    for name, wk, bk, nin, nout in specs:
        W = np.asarray(params[wk], dtype=np.float32)
        b = np.asarray(params[bk], dtype=np.float32).reshape(-1)
        if W.shape != (nout, nin) or b.shape[0] != nout:
            raise ValueError(f"Bad shape for {name}: W={W.shape}, b={b.shape}")
        q, scales = quantize_layer(W)
        scales_bytes = np.asarray(scales, dtype="<f4").tobytes(order="C")
        weights_bytes = q.tobytes(order="C")
        bias_bytes = np.asarray(b, dtype="<f4").tobytes(order="C")

        scales_offset = len(payload)
        payload.extend(scales_bytes)
        weights_offset = len(payload)
        payload.extend(weights_bytes)
        bias_offset = len(payload)
        payload.extend(bias_bytes)

        layers_meta.append({
            "name": name,
            "in": int(nin),
            "out": int(nout),
            "scalesOffset": int(scales_offset),
            "scalesLength": int(nout),
            "weightsOffset": int(weights_offset),
            "weightsLength": int(nout * nin),
            "biasOffset": int(bias_offset),
            "biasLength": int(nout),
        })

    header = {
        "format": FORMAT_NAME,
        "name": MODEL_NAME,
        "version": MODEL_VERSION,
        "featureVersion": FEATURE_VERSION,
        "inputSize": INPUT_SIZE,
        "hidden1": HIDDEN1,
        "hidden2": HIDDEN2,
        "outputSize": OUTPUT_SIZE,
        "quantization": QUANTIZATION,
        "parameterCount": PARAMETER_COUNT,
        "layers": layers_meta,
        "metadata": _jsonable(metadata if metadata is not None else {}),
    }
    header_bytes = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return b"GML1" + struct.pack("<I", len(header_bytes)) + header_bytes + bytes(payload)


def parse_model_binary(blob):
    """Parse GML1 bytes -> (dequant_layers, header).

    Each dequant layer dict has 'W' (out,in) float32 dequantized weights and 'b'
    (out,) float32 biases (plus metadata/quantized arrays for inspection).
    """
    if isinstance(blob, (str, os.PathLike)):
        with open(blob, "rb") as fh:
            blob = fh.read()
    mv = memoryview(blob)
    if len(mv) < 8 or bytes(mv[:4]) != b"GML1":
        raise ValueError("Not a GML1 binary blob")
    (hlen,) = struct.unpack("<I", bytes(mv[4:8]))
    header_end = 8 + int(hlen)
    if header_end > len(mv):
        raise ValueError("Truncated GML1 header")
    header = json.loads(bytes(mv[8:header_end]).decode("utf-8"))
    payload = bytes(mv[header_end:])

    layers = []
    for lm in header["layers"]:
        nin = int(lm["in"])
        nout = int(lm["out"])
        scales = np.frombuffer(payload, dtype="<f4", count=int(lm["scalesLength"]), offset=int(lm["scalesOffset"])).astype(np.float32, copy=True)
        qw = np.frombuffer(payload, dtype=np.int8, count=int(lm["weightsLength"]), offset=int(lm["weightsOffset"])).reshape(nout, nin).copy()
        bias = np.frombuffer(payload, dtype="<f4", count=int(lm["biasLength"]), offset=int(lm["biasOffset"])).astype(np.float32, copy=True).reshape(-1)
        if scales.size != nout or bias.size != nout or qw.shape != (nout, nin):
            raise ValueError(f"Malformed layer {lm.get('name')} in GML1 payload")
        W = dequantize_layer(qw, scales)
        layers.append({
            "name": lm["name"],
            "in": nin,
            "out": nout,
            "W": W,
            "b": bias,
            "weight": W,
            "weights": W,
            "bias": bias,
            "scales": scales,
            "qweights": qw,
        })
    return layers, header


def _jsonable(obj):
    if isinstance(obj, dict):
        return {str(k): _jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_jsonable(v) for v in obj]
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.floating):
        return float(obj)
    if isinstance(obj, (np.bool_, bool)):
        return bool(obj)
    if isinstance(obj, np.ndarray):
        return _jsonable(obj.tolist())
    return obj


def write_js_model(js_path, blob, info):
    parent = os.path.dirname(os.path.abspath(js_path))
    os.makedirs(parent, exist_ok=True)
    b64 = base64.b64encode(blob).decode("ascii")
    info_json = json.dumps(_jsonable(info), ensure_ascii=False, separators=(",", ":"))
    content = (
        f'globalThis.GOMOKU_MODEL_BASE64 = "{b64}";\n'
        f"globalThis.GOMOKU_MODEL_INFO = {info_json};\n"
        "if (typeof module !== 'undefined' && module.exports) { module.exports = { base64: globalThis.GOMOKU_MODEL_BASE64, info: globalThis.GOMOKU_MODEL_INFO }; }\n"
    )
    with open(js_path, "w", encoding="utf-8") as fh:
        fh.write(content)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

def _rounded6(arr):
    r = np.round(np.asarray(arr, dtype=np.float64), 6) + 0.0
    return r.tolist()


def build_fixtures(dequant_layers):
    rng = np.random.default_rng(20261224)
    specs = []

    b = np.zeros(225, dtype=np.int8)
    specs.append(("empty-center", b, 1, -1, [112, 111, 113, 97, 127, 96, 128, 98]))

    b = np.zeros(225, dtype=np.int8)
    for x, y, p in [(1, 0, 1), (0, 1, 1), (1, 1, 1), (2, 0, 2), (0, 2, 2), (2, 2, 2), (3, 1, 1)]:
        b[idx_xy(x, y)] = p
    specs.append(("corner-top-left-patch", b, 1, idx_xy(0, 2), [0, 1, 15, 16, 2, 30, 45, 46]))

    b = np.zeros(225, dtype=np.int8)
    for x, y, p in [(13, 14, 2), (14, 13, 2), (13, 13, 2), (12, 14, 1), (14, 12, 1), (12, 12, 1), (11, 13, 2)]:
        b[idx_xy(x, y)] = p
    specs.append(("corner-bottom-right-patch", b, 2, idx_xy(14, 12), [224, 223, 209, 208, 221, 210, 222, 194]))

    b = np.zeros(225, dtype=np.int8)
    b[idx_xy(0, 0)] = 1
    b[idx_xy(2, 0)] = 2
    b[idx_xy(0, 2)] = 2
    b[idx_xy(5, 0)] = 1
    specs.append(("top-edge-last-move-zero", b, 2, 0, [1, 15, 16, 14, 30, 3, 45, 7]))

    b = np.zeros(225, dtype=np.int8)
    for x, p in [(3, 2), (4, 1), (5, 1), (6, 1), (8, 2), (10, 1)]:
        b[idx_xy(x, 7)] = p
    specs.append(("horizontal-battle", b, 1, idx_xy(10, 7),
                  [idx_xy(7, 7), idx_xy(2, 7), idx_xy(9, 7), idx_xy(11, 7), idx_xy(5, 6), idx_xy(5, 8), idx_xy(1, 7), idx_xy(12, 7)]))

    b = np.zeros(225, dtype=np.int8)
    for y, p in [(2, 2), (3, 1), (4, 1), (5, 1), (7, 2), (9, 1)]:
        b[idx_xy(7, y)] = p
    specs.append(("vertical-battle", b, 1, idx_xy(7, 9),
                  [idx_xy(7, 6), idx_xy(7, 1), idx_xy(7, 8), idx_xy(7, 10), idx_xy(6, 4), idx_xy(8, 4), idx_xy(7, 0), idx_xy(6, 6)]))

    b = np.zeros(225, dtype=np.int8)
    for x, y in [(3, 4), (4, 5), (6, 7), (7, 8)]:
        b[idx_xy(x, y)] = 1
    b[idx_xy(2, 3)] = 2
    specs.append(("diagonal-main-gap-win", b, 1, idx_xy(2, 3),
                  [idx_xy(5, 6), idx_xy(8, 9), idx_xy(1, 2), idx_xy(9, 10), idx_xy(5, 5), idx_xy(4, 6), idx_xy(10, 10), idx_xy(2, 8)]))

    b = np.zeros(225, dtype=np.int8)
    for x, y in [(4, 10), (5, 9), (7, 7), (8, 6)]:
        b[idx_xy(x, y)] = 2
    b[idx_xy(9, 5)] = 1
    specs.append(("diagonal-anti-gap-win", b, 2, idx_xy(9, 5),
                  [idx_xy(6, 8), idx_xy(3, 11), idx_xy(4, 11), idx_xy(10, 4), idx_xy(6, 7), idx_xy(5, 8), idx_xy(2, 12), idx_xy(11, 3)]))

    b = np.zeros(225, dtype=np.int8)
    for x in (2, 3, 5, 6):
        b[idx_xy(x, 7)] = 1
    b[idx_xy(0, 7)] = 2
    b[idx_xy(10, 7)] = 2
    specs.append(("jump-four-split-pattern", b, 1, idx_xy(6, 7),
                  [idx_xy(4, 7), idx_xy(1, 7), idx_xy(7, 7), idx_xy(4, 6), idx_xy(4, 8), idx_xy(3, 6), idx_xy(8, 7), idx_xy(12, 7)]))

    b = np.zeros(225, dtype=np.int8)
    for x, y in [(5, 7), (6, 7), (7, 5), (7, 6)]:
        b[idx_xy(x, y)] = 1
    b[idx_xy(3, 3)] = 2
    specs.append(("double-open-three-center", b, 1, idx_xy(3, 3),
                  [idx_xy(7, 7), idx_xy(4, 7), idx_xy(8, 7), idx_xy(7, 4), idx_xy(7, 8), idx_xy(6, 6), idx_xy(8, 6), idx_xy(5, 5)]))

    b = np.zeros(225, dtype=np.int8)
    for x in (4, 5, 6, 7):
        b[idx_xy(x, 8)] = 2
    b[idx_xy(10, 3)] = 1
    b[idx_xy(11, 3)] = 1
    specs.append(("must-block-opp-open-four", b, 1, idx_xy(10, 3),
                  [idx_xy(3, 8), idx_xy(8, 8), idx_xy(12, 3), idx_xy(9, 3), idx_xy(6, 7), idx_xy(6, 9), idx_xy(0, 0), 224]))

    b = np.zeros(225, dtype=np.int8)
    # Deterministic crowded board with no pre-existing five; last_move at 224.
    cells_order = rng.permutation(225).tolist()
    placed = 0
    last_placed = 112
    for c in cells_order:
        if placed >= 78 or c == 224:
            continue
        pl = 1 if (placed % 2 == 0) else 2
        b[c] = pl
        if check_win_at(b, c, pl) is not None:
            b[c] = 0
            continue
        last_placed = c
        placed += 1
    b[224] = 1
    if check_win_at(b, 224, 1) is not None:
        b[224] = 0
        last_move_12 = last_placed
        # Place black somewhere adjacent-free instead: keep 224 occupied by white if needed
        b[224] = 2
        if check_win_at(b, 224, 2) is not None:
            b[224] = 0
            last_move_12 = last_placed
        else:
            last_move_12 = 224
    else:
        last_move_12 = 224
    specs.append(("crowded-late-game-corner-last-move", b, 2, last_move_12,
                  [112, 110, 114, 108, 120, 105, 223, 209]))

    cases = []
    for name, board, player, last_move, preferred in specs:
        arr = np.asarray(board, dtype=np.int8).reshape(225)
        chosen = []
        seen = set()
        for c in preferred:
            ci = int(c)
            if 0 <= ci < 225 and arr[ci] == 0 and ci not in seen:
                chosen.append(ci)
                seen.add(ci)
        # Fill remaining candidates with local (radius-2) then all legal cells deterministically.
        fillers = get_candidates(arr, radius=3) + list(range(225))
        for ci in fillers:
            if len(chosen) >= min(8, int(np.sum(arr == 0))):
                break
            ci = int(ci)
            if arr[ci] == 0 and ci not in seen:
                chosen.append(ci)
                seen.add(ci)
        feats = np.stack([extract_features(arr, player, c, last_move) for c in chosen]).astype(np.float32)
        logits = np.asarray(forward_logits(dequant_layers, feats), dtype=np.float64).reshape(-1)
        cases.append({
            "name": name,
            "board": [int(v) for v in arr.tolist()],
            "player": int(player),
            "lastMove": int(last_move),
            "candidates": [int(c) for c in chosen],
            "features": _rounded6(feats),
            "logits": _rounded6(logits),
        })

    return {
        "format": FORMAT_NAME,
        "featureVersion": FEATURE_VERSION,
        "inputSize": INPUT_SIZE,
        "cases": cases,
    }


def idx_xy(x, y):
    return int(y) * 15 + int(x)


# ---------------------------------------------------------------------------
# Training loops and orchestration
# ---------------------------------------------------------------------------

def run_training_epochs(params, X_train, Y_train, val_X, val_Y, opt, epochs, batch_size, l2, lr_decay,
                        shuffle_rng, phase_name):
    history = []
    n = X_train.shape[0]
    if n == 0 or epochs <= 0:
        return history
    bs = max(1, min(int(batch_size), n))
    best_val_loss = float("inf")
    best_params = None
    best_epoch = 0
    for ep in range(int(epochs)):
        lr = opt.learning_rate * (float(lr_decay) ** ep)
        perm = shuffle_rng.permutation(n)
        for start in range(0, n, bs):
            bidx = perm[start:start + bs]
            _, grads = loss_and_gradients(params, X_train[bidx], Y_train[bidx], l2=l2)
            opt.step(grads, learning_rate=lr)
        tr_loss, tr_t1, _ = evaluate_model_loss(params, X_train, Y_train, l2=l2)
        va_loss, va_t1, va_t3 = (evaluate_model_loss(params, val_X, val_Y, l2=l2)
                                 if val_X is not None and len(val_X) else (None, None, None))
        entry = {
            "epoch": int(ep + 1),
            "phase": phase_name,
            "learningRate": float(lr),
            "trainLoss": float(tr_loss),
            "valLoss": float(va_loss) if va_loss is not None else None,
            "trainTop1": float(tr_t1),
            "valTop1": float(va_t1) if va_t1 is not None else None,
            "valTop3": float(va_t3) if va_t3 is not None else None,
        }
        entry["isBest"] = bool(va_loss is not None and va_loss < best_val_loss)
        if entry["isBest"]:
            best_val_loss = float(va_loss)
            best_params = copy.deepcopy(params)
            best_epoch = int(ep + 1)
        history.append(entry)
        print(f"[{phase_name}] epoch {ep + 1}/{epochs} lr={lr:.6f} "
              f"train_loss={tr_loss:.4f} val_loss={va_loss if va_loss is None else round(va_loss, 4)} "
              f"train_top1={tr_t1:.4f} val_top1={None if va_t1 is None else round(va_t1, 4)} "
              f"val_top3={None if va_t3 is None else round(va_t3, 4)}", flush=True)
    if best_params is not None:
        for key in params:
            params[key][...] = best_params[key]
        print(f"[{phase_name}] Restored best validation checkpoint from epoch {best_epoch} "
              f"(val_loss={best_val_loss:.4f})", flush=True)
    return history


def train_pipeline(args):
    t_total_start = time.perf_counter()
    ss = np.random.SeedSequence(int(args.seed))
    rng_init, rng_a, rng_b, rng_val, rng_urgent, rng_eval, rng_shuffle = [
        np.random.default_rng(s) for s in ss.spawn(7)
    ]

    positions = max(2, int(args.positions))
    n_a_target = positions // 2
    n_b_target = positions - n_a_target
    n_val_target = max(48, min(1000, int(round(positions * 0.12))))
    k = max(1, int(args.k))
    max_moves = max(10, int(args.max_moves))

    print("=" * 72, flush=True)
    print(f"Gomoku-Lite training: positions={positions} (A={n_a_target}, B={n_b_target}), "
          f"k={k}, batch={args.batch_size}, lr={args.learning_rate}, seed={args.seed}", flush=True)

    # Phase A: teacher behavior self-play.
    print(f"[Phase A] Generating ~{n_a_target} teacher self-play positions...", flush=True)
    data_a = generate_positions(
        n_a_target, k=k, max_moves=max_moves, mode="teacher", params=None,
        rng=rng_a, start_game_id=1, label="phase-A",
    )
    phase_a_stats = dict(data_a["stats"])
    phase_a_seconds = float(phase_a_stats["seconds"])
    print(f"[Phase A] Done: {data_a['stats']['positions']} positions, {data_a['stats']['games']} games, "
          f"{data_a['stats']['seconds']:.2f}s (urgent={data_a['stats']['urgentPositions']}, "
          f"block={data_a['stats']['blockPositions']}, avg_moves={data_a['stats']['avgGameMoves']:.1f})", flush=True)

    # Independent-seed validation trajectories (separate games, disjoint game IDs).
    print(f"[Validation] Generating {n_val_target} positions from independent-seed trajectories...", flush=True)
    val_data = generate_positions(
        n_val_target, k=k, max_moves=max_moves, mode="teacher", params=None,
        rng=rng_val, start_game_id=1_000_000, label="validation",
    )
    val_X, val_Y = val_data["X"], val_data["Y"]

    # Initialize He model and save untrained snapshot for initial metrics & opponent AI.
    params = init_params(rng_init)
    initial_params = copy.deepcopy(params)
    l2 = float(args.l2)

    init_val_loss, initial_val_top1, initial_val_top3 = evaluate_model_loss(params, val_X, val_Y, l2=l2)
    print(f"[Init] Untrained model: val_loss={init_val_loss:.4f}, "
          f"val_top1={initial_val_top1:.4f}, val_top3={initial_val_top3:.4f}", flush=True)

    # Pretrain on Phase A.
    t_pre_start = time.perf_counter()
    opt = AdamOptimizer(params, learning_rate=args.learning_rate, clip_norm=args.grad_clip)
    print(f"[Pretrain] Training for {args.pretrain_epochs} epochs on {len(data_a['X'])} Phase-A positions...", flush=True)
    pretrain_history = run_training_epochs(
        params, data_a["X"], data_a["Y"], val_X, val_Y, opt,
        epochs=args.pretrain_epochs, batch_size=args.batch_size, l2=l2,
        lr_decay=args.lr_decay, shuffle_rng=rng_shuffle, phase_name="pretrain",
    )
    pretrain_seconds = time.perf_counter() - t_pre_start

    # Phase B: DAgger with the current pretrained model choosing most moves.
    print(f"[Phase B / DAgger] Generating {n_b_target} model-visited positions labeled by teacher...", flush=True)
    data_b = generate_positions(
        n_b_target, k=k, max_moves=max_moves, mode="model", params=params,
        rng=rng_b, start_game_id=data_a["nextGameId"], label="phase-B",
    )
    print(f"[Phase B] Done: {data_b['stats']['positions']} positions, {data_b['stats']['games']} games, "
          f"{data_b['stats']['seconds']:.2f}s (urgent={data_b['stats']['urgentPositions']}, "
          f"block={data_b['stats']['blockPositions']}, avg_moves={data_b['stats']['avgGameMoves']:.1f})", flush=True)
    phase_b_stats = dict(data_b["stats"])
    data_b_seconds = float(phase_b_stats["seconds"])

    # Merge A + B in preallocated arrays to avoid duplicating feature tensors.
    n_total = len(data_a["X"]) + len(data_b["X"])
    X_train = np.empty((n_total, k, INPUT_SIZE), dtype=np.float32)
    Y_train = np.empty((n_total, k), dtype=np.float32)
    X_train[: len(data_a["X"])] = data_a["X"]
    X_train[len(data_a["X"]):] = data_b["X"]
    Y_train[: len(data_a["Y"])] = data_a["Y"]
    Y_train[len(data_a["Y"]):] = data_b["Y"]
    train_game_id_min = int(min(data_a["stats"]["gameIdMin"], data_b["stats"]["gameIdMin"])) if n_total else 1
    train_game_id_max = int(max(data_a["stats"]["gameIdMax"], data_b["stats"]["gameIdMax"])) if n_total else 0
    data_a.clear()
    data_b.clear()
    gc.collect()

    # Final training on A+B aggregate.
    t_final_start = time.perf_counter()
    opt_final = AdamOptimizer(params, learning_rate=args.learning_rate, clip_norm=args.grad_clip)
    print(f"[Final train] Training for {args.epochs} epochs on {n_total} aggregated A+B positions...", flush=True)
    final_history = run_training_epochs(
        params, X_train, Y_train, val_X, val_Y, opt_final,
        epochs=args.epochs, batch_size=args.batch_size, l2=l2,
        lr_decay=args.lr_decay, shuffle_rng=rng_shuffle, phase_name="final",
    )
    final_train_seconds = time.perf_counter() - t_final_start

    val_loss, val_top1, val_top3 = evaluate_model_loss(params, val_X, val_Y, l2=l2)
    print(f"[Final model] float val_loss={val_loss:.4f}, val_top1={val_top1:.4f}, val_top3={val_top3:.4f}", flush=True)

    # Evaluations: tactics (raw vs protected), games vs untrained AI (and optional heuristic baseline).
    t_eval_start = time.perf_counter()
    urgent_cases, block_cases, tactical_set_info = build_tactical_eval_sets(int(rng_urgent.integers(0, 2**31 - 1)))
    print(f"[Eval] Tactical sets built: {tactical_set_info}", flush=True)

    tactics_float = evaluate_tactics(params, urgent_cases, block_cases, k=k)
    print(f"[Eval] Float model tactics: raw win recall={tactics_float['rawImmediateWinRecall']:.4f}, "
          f"protected pass={tactics_float['protectedTacticalPassRate']:.4f}, "
          f"must-block pass={tactics_float['protectedMustBlockPassRate']:.4f}", flush=True)

    max_eval_moves = max(20, int(args.max_eval_moves))
    games_vs_untrained = play_evaluation_games(
        params, initial_params, num_games=args.eval_games, max_moves=max_eval_moves,
        k=k, rng=rng_eval, temperature=args.eval_temperature, b_is_heuristic=False,
    )
    print(f"[Eval] vs untrained model AI ({games_vs_untrained['games']} games): "
          f"{games_vs_untrained['wins']}W / {games_vs_untrained['losses']}L / {games_vs_untrained['draws']}D, "
          f"win_rate={games_vs_untrained['winRate']}, avg_moves={games_vs_untrained['avgMoves']:.1f}", flush=True)

    games_vs_baseline = None
    if int(args.baseline_games) > 0:
        games_vs_baseline = play_evaluation_games(
            params, None, num_games=args.baseline_games, max_moves=max_eval_moves,
            k=k, rng=rng_eval, temperature=args.eval_temperature, b_is_heuristic=True,
        )
        print(f"[Eval] vs protected heuristic AI ({games_vs_baseline['games']} games): "
              f"{games_vs_baseline['wins']}W / {games_vs_baseline['losses']}L / {games_vs_baseline['draws']}D, "
              f"win_rate={games_vs_baseline['winRate']}, avg_moves={games_vs_baseline['avgMoves']:.1f}", flush=True)
    eval_seconds = time.perf_counter() - t_eval_start

    # Quantization: pack once to quantize weights, parse back and compare logits.
    tmp_blob = pack_model_binary(params, metadata={})
    deq_layers, _ = parse_model_binary(tmp_blob)
    n_quant_samples = min(len(val_X), 512)
    X_q = val_X[:n_quant_samples]
    float_q_logits = np.asarray(forward_logits(params, X_q), dtype=np.float64).reshape(-1)
    quant_q_logits = np.asarray(forward_logits(deq_layers, X_q), dtype=np.float64).reshape(-1)
    abs_err = np.abs(float_q_logits - quant_q_logits)
    quant_err_max = float(abs_err.max()) if abs_err.size else 0.0
    quant_err_mean = float(abs_err.mean()) if abs_err.size else 0.0

    _, q_val_top1, q_val_top3 = evaluate_model_loss(deq_layers, val_X, val_Y, l2=0.0)
    tactics_quant = evaluate_tactics(deq_layers, urgent_cases, block_cases, k=k)
    print(f"[Quant] INT8 dequant vs float logits (n_pos={n_quant_samples}): "
          f"max_abs_err={quant_err_max:.6f}, mean_abs_err={quant_err_mean:.6f}; "
          f"quantized val_top1={q_val_top1:.4f}, val_top3={q_val_top3:.4f}", flush=True)

    trained_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    duration_so_far = time.perf_counter() - t_total_start

    training_summary = {
        "samples": int(n_total),
        "phaseASamples": int(n_a_target),
        "phaseBSamples": int(n_b_target),
        "validationSamples": int(len(val_X)),
        "validationGames": int(val_data["stats"]["games"]),
        "pretrainEpochs": int(args.pretrain_epochs),
        "epochs": int(args.epochs),
        "initialValTop1": float(initial_val_top1),
        "floatValTop1": float(val_top1),
        "floatValTop3": float(val_top3),
        "valTop1": float(q_val_top1),
        "valTop3": float(q_val_top3),
        "rawImmediateWinRecall": tactics_quant["rawImmediateWinRecall"],
        "tacticalPassRate": tactics_quant["protectedTacticalPassRate"],
        "floatRawImmediateWinRecall": tactics_float["rawImmediateWinRecall"],
        "floatTacticalPassRate": tactics_float["protectedTacticalPassRate"],
        "mustBlockPassRate": tactics_quant["protectedMustBlockPassRate"],
        "blockSelectionPassRate": tactics_quant["protectedBlockSelectionRate"],
        "singleThreatBlockCases": tactics_quant["singleThreatBlockCases"],
        "singleThreatBlockPassRate": tactics_quant["protectedSingleThreatBlockPassRate"],
        "modelWinRate": games_vs_untrained["winRate"],
        "winLossDrawVsUntrained": {
            "wins": games_vs_untrained["wins"],
            "losses": games_vs_untrained["losses"],
            "draws": games_vs_untrained["draws"],
            "games": games_vs_untrained["games"],
        },
        "quantizationMaxAbsError": quant_err_max,
        "quantizationMeanAbsError": quant_err_mean,
        "durationSeconds": float(duration_so_far),
        "testConfig": {
            "positions": int(positions),
            "k": int(k),
            "batchSize": int(args.batch_size),
            "learningRate": float(args.learning_rate),
            "lrDecay": float(args.lr_decay),
            "l2": float(l2),
            "gradClip": float(args.grad_clip),
            "maxMoves": int(max_moves),
            "evalGames": int(args.eval_games),
            "maxEvalMoves": int(max_eval_moves),
            "evalTemperature": float(args.eval_temperature),
            "baselineGames": int(args.baseline_games),
            "seed": int(args.seed),
            "urgentCases": int(tactical_set_info["urgentCases"]),
            "mustBlockCases": int(tactical_set_info["mustBlockCases"]),
            "validationSeedOffset": "SeedSequence(seed).spawn independent validation generator",
        },
    }

    header_metadata = {
        "trainedAt": trained_at,
        "framework": "numpy-float32-mlp",
        "seed": int(args.seed),
        "samples": int(n_total),
        "validationSamples": int(len(val_X)),
        "pretrainEpochs": int(args.pretrain_epochs),
        "epochs": int(args.epochs),
        "initialValTop1": float(initial_val_top1),
        "valTop1": float(q_val_top1),
        "valTop3": float(q_val_top3),
        "rawImmediateWinRecall": tactics_quant["rawImmediateWinRecall"],
        "tacticalPassRate": tactics_quant["protectedTacticalPassRate"],
        "winRateVsUntrained": games_vs_untrained["winRate"],
    }

    blob = pack_model_binary(params, metadata=header_metadata)
    final_layers, parsed_header = parse_model_binary(blob)
    sha256 = hashlib.sha256(blob).hexdigest()
    quantized_bytes = len(blob)

    # Verify round-trip of the FINAL binary bytes (including non-empty metadata header).
    test_vec = X_q[: min(32, len(X_q))]
    lg_a = forward_logits(deq_layers, test_vec)
    lg_b = forward_logits(final_layers, test_vec)
    if not np.allclose(lg_a, lg_b, atol=1e-6, rtol=0):
        raise RuntimeError("Final GML1 round-trip logits mismatch")

    fixtures = build_fixtures(final_layers)
    total_seconds = time.perf_counter() - t_total_start

    # Write all requested artifacts (auto-create parent directories).
    for path in (args.out, args.js_out, args.report, args.fixtures):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)

    with open(args.out, "wb") as fh:
        fh.write(blob)

    model_info = {
        "name": MODEL_NAME,
        "version": MODEL_VERSION,
        "featureVersion": FEATURE_VERSION,
        "parameterCount": PARAMETER_COUNT,
        "quantizedBytes": int(quantized_bytes),
        "sha256": sha256,
        "trainedAt": trained_at,
        "trainingSummary": _jsonable(training_summary),
    }
    write_js_model(args.js_out, blob, model_info)

    with open(args.fixtures, "w", encoding="utf-8") as fh:
        json.dump(_jsonable(fixtures), fh, separators=(",", ":"), ensure_ascii=False)

    payload_bytes = quantized_bytes - (8 + struct.unpack("<I", blob[4:8])[0])
    report = {
        "format": FORMAT_NAME,
        "name": MODEL_NAME,
        "version": MODEL_VERSION,
        "featureVersion": FEATURE_VERSION,
        "architecture": {
            "inputSize": INPUT_SIZE,
            "hidden1": HIDDEN1,
            "hidden2": HIDDEN2,
            "outputSize": OUTPUT_SIZE,
            "layers": [
                {"name": "fc1", "in": 500, "out": 64, "activation": "relu"},
                {"name": "fc2", "in": 64, "out": 64, "activation": "relu"},
                {"name": "fc3", "in": 64, "out": 1, "activation": "linear"},
            ],
        },
        "parameterCount": PARAMETER_COUNT,
        "quantization": QUANTIZATION,
        "quantizedBytes": int(quantized_bytes),
        "payloadBytes": int(payload_bytes),
        "sha256": sha256,
        "trainedAt": trained_at,
        "seed": int(args.seed),
        "durationSeconds": float(total_seconds),
    }
    report["timing"] = {
        "phaseADataSeconds": float(phase_a_seconds),
        "validationDataSeconds": float(val_data["stats"]["seconds"]),
        "pretrainSeconds": float(pretrain_seconds),
        "phaseBDataSeconds": float(data_b_seconds),
        "finalTrainSeconds": float(final_train_seconds),
        "evalSeconds": float(eval_seconds),
        "totalSeconds": float(total_seconds),
    }
    report.update({
        "config": _jsonable(vars(args)),
        "data": {
            "phaseA": phase_a_stats,
            "phaseB": phase_b_stats,
            "validation": val_data["stats"],
            "trainPositions": int(n_total),
            "validationPositions": int(len(val_X)),
            "validationGameIdsRange": [int(val_data["stats"]["gameIdMin"]), int(val_data["stats"]["gameIdMax"])],
            "trainGameIdsRange": [int(train_game_id_min), int(train_game_id_max)],
            "gameIdsDisjoint": bool(train_game_id_max < val_data["stats"]["gameIdMin"]),
            "independentValidationSeed": True,
            "featureDType": "float32",
            "trainFeatureMB": float(X_train.nbytes / (1024 * 1024)),
        },
        "loss": {
            "initialValLoss": float(init_val_loss),
            "finalFloatValLoss": float(val_loss),
            "initialValTop1": float(initial_val_top1),
            "initialValTop3": float(initial_val_top3),
            "valTop1": float(val_top1),
            "valTop3": float(val_top3),
            "quantizedValTop1": float(q_val_top1),
            "quantizedValTop3": float(q_val_top3),
            "pretrainHistory": pretrain_history,
            "history": final_history,
            "curve": pretrain_history + final_history,
        },
        "initialValTop1": float(initial_val_top1),
        "valTop1": float(val_top1),
        "valTop3": float(val_top3),
        "pretrainHistory": pretrain_history,
        "history": final_history,
        "rawImmediateWinRecall": tactics_float["rawImmediateWinRecall"],
        "tacticalPassRate": tactics_float["protectedTacticalPassRate"],
        "tactics": {
            "floatModel": tactics_float,
            "quantizedModel": tactics_quant,
            "sets": tactical_set_info,
        },
        "gamesVsUntrained": games_vs_untrained,
        "winRateVsUntrained": games_vs_untrained["winRate"],
        "gamesVsHeuristic": games_vs_baseline,
        "quantizationError": {
            "maxAbsError": quant_err_max,
            "meanAbsError": float(quant_err_mean),
            "samplePositions": int(n_quant_samples),
            "candidateLogits": int(abs_err.size),
        },
        "artifacts": {
            "modelPath": os.path.abspath(args.out),
            "jsPath": os.path.abspath(args.js_out),
            "reportPath": os.path.abspath(args.report),
            "fixturesPath": os.path.abspath(args.fixtures),
            "fixturesCases": len(fixtures["cases"]),
            "jsBytes": os.path.getsize(args.js_out),
            "fixturesBytes": os.path.getsize(args.fixtures),
        },
        "headerLayers": parsed_header["layers"],
    })

    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(_jsonable(report), fh, indent=2, ensure_ascii=False)

    print("=" * 72, flush=True)
    print(f"Exported binary : {args.out} ({quantized_bytes} bytes, {quantized_bytes / 1024:.2f} KiB)", flush=True)
    print(f"Exported JS     : {args.js_out} ({os.path.getsize(args.js_out)} bytes)", flush=True)
    print(f"Exported report : {args.report}", flush=True)
    print(f"Exported fixtures: {args.fixtures} ({os.path.getsize(args.fixtures)} bytes, {len(fixtures['cases'])} cases)", flush=True)
    print(f"SHA-256         : {sha256}", flush=True)
    print(f"Summary: initial_top1={initial_val_top1:.4f} -> float top1={val_top1:.4f} top3={val_top3:.4f} "
          f"(quant top1={q_val_top1:.4f} top3={q_val_top3:.4f}); raw_win_recall={tactics_float['rawImmediateWinRecall']:.4f}; "
          f"protected_pass={tactics_float['protectedTacticalPassRate']:.4f}; "
          f"vs_untrained={games_vs_untrained['wins']}W/{games_vs_untrained['losses']}L/{games_vs_untrained['draws']}D; "
          f"total_time={total_seconds:.2f}s", flush=True)
    return report


def build_arg_parser():
    p = argparse.ArgumentParser(description="Train Gomoku-Lite MLP with NumPy and export INT8 GML1 model.")
    p.add_argument("--positions", type=int, default=10000, help="Total training positions (split between phases A and B).")
    p.add_argument("--pretrain-epochs", type=int, default=2, help="Epochs of pretraining on phase A teacher play.")
    p.add_argument("--epochs", type=int, default=7, help="Epochs of final training on aggregated A+B data.")
    p.add_argument("--batch-size", type=int, default=64, help="Mini-batch size in positions (each with K candidates).")
    p.add_argument("--k", type=int, default=12, help="Candidates per position (default 12).")
    p.add_argument("--learning-rate", type=float, default=0.003, help="Adam initial learning rate.")
    p.add_argument("--eval-games", type=int, default=16, help="Games vs untrained model AI (alternating colors).")
    p.add_argument("--seed", type=int, default=20261224, help="Global random seed.")
    p.add_argument("--out", default="models/gomoku-lite.bin", help="Output GML1 binary path.")
    p.add_argument("--js-out", default="src/model-data.js", help="Output classic JS model-data script path.")
    p.add_argument("--report", default="models/training-report.json", help="Output training report JSON path.")
    p.add_argument("--fixtures", default="tests/fixtures/model-fixtures.json", help="Output feature/logit fixtures JSON path.")
    # Extra knobs with defaults matching the recommended recipe.
    p.add_argument("--max-moves", type=int, default=85, help="Max moves per data-generation game (default 85).")
    p.add_argument("--lr-decay", type=float, default=0.95, help="Per-epoch learning-rate multiplier.")
    p.add_argument("--l2", type=float, default=1e-5, help="L2 weight decay coefficient on sum(W^2).")
    p.add_argument("--grad-clip", type=float, default=5.0, help="Global gradient norm clip (0 disables).")
    p.add_argument("--baseline-games", type=int, default=0, help="Optional games vs protected heuristic AI (0 disables).")
    p.add_argument("--max-eval-moves", type=int, default=90, help="Max moves per evaluation game.")
    p.add_argument("--eval-temperature", type=float, default=0.8, help="Softmax temperature for non-greedy AI move sampling.")
    return p


def main(argv=None):
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    if args.grad_clip <= 0:
        args.grad_clip = None
    return train_pipeline(args)


if __name__ == "__main__":
    main()
