#!/usr/bin/env python3
"""Gomoku-Lite 小模型训练与量化导出（纯 NumPy，无 PyTorch 依赖）。

架构：500 -> 64 (ReLU) -> 64 (ReLU) -> 1（候选点评分，listwise softmax 交叉熵）。
流程：启发式教师自对弈预训练 -> 学生自对弈 DAgger 教师标注微调 -> INT8 按列量化 -> GML1 导出。
"""
import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")

import argparse
import base64
import hashlib
import json
import math
import struct
import time
from pathlib import Path

import numpy as np

SIZE = 15
CELL_COUNT = SIZE * SIZE
EMPTY, BLACK, WHITE = 0, 1, 2
CENTER_INDEX = 112
DIRECTIONS = [(1, 0), (0, 1), (1, 1), (1, -1)]
WINDOW_RADIUS = 5
PATCH = 11
PLANE_SIZE = PATCH * PATCH
PLANE_FEATURES = PLANE_SIZE * 4
FEATURE_SIZE = 500
K_CANDIDATES = 12

ROOT = Path(__file__).resolve().parent.parent


def other_player(p):
    return WHITE if p == BLACK else BLACK


def to_xy(idx):
    return idx % SIZE, idx // SIZE


def to_index(x, y):
    return y * SIZE + x


def in_bounds(x, y):
    return 0 <= x < SIZE and 0 <= y < SIZE


# ---------------- 标量参考实现（供测试与教师使用） ----------------

def inspect_line_scalar(board, index, player, dx, dy):
    x, y = to_xy(index)
    count = 1
    nx, ny = x + dx, y + dy
    while in_bounds(nx, ny) and int(board[ny * SIZE + nx]) == player:
        count += 1
        nx += dx
        ny += dy
    left_open = in_bounds(nx, ny) and int(board[ny * SIZE + nx]) == EMPTY

    nx, ny = x - dx, y - dy
    while in_bounds(nx, ny) and int(board[ny * SIZE + nx]) == player:
        count += 1
        nx -= dx
        ny -= dy
    right_open = in_bounds(nx, ny) and int(board[ny * SIZE + nx]) == EMPTY
    return count, int(left_open) + int(right_open)


def get_max_window_scalar(board, index, player, dx, dy, win_size=5):
    opp = other_player(player)
    x, y = to_xy(index)
    best = 0
    for start in range(-(win_size - 1), 1):
        cnt = 0
        blocked = False
        for k in range(win_size):
            step = start + k
            nx, ny = x + step * dx, y + step * dy
            if not in_bounds(nx, ny):
                blocked = True
                break
            v = int(board[ny * SIZE + nx])
            if v == opp:
                blocked = True
                break
            if step == 0 or v == player:
                cnt += 1
        if not blocked and cnt > best:
            best = cnt
    return best


# ---------------- 向量化特征（与 src/features.js 严格一致） ----------------

def inspect_line_many(board, indices, player, dx, dy):
    """向量化等价于 inspect_line_scalar（假想中心为 player）。"""
    indices = np.asarray(indices, dtype=np.int64)
    xs = indices % SIZE
    ys = indices // SIZE
    n = indices.shape[0]
    b16 = board.reshape(-1).astype(np.int16)
    counts = np.ones(n, dtype=np.int32)
    open_ends = np.zeros(n, dtype=np.int32)
    for sign in (1, -1):
        done = np.zeros(n, dtype=bool)
        first_non_player = np.full(n, -1, dtype=np.int16)
        for step in range(1, SIZE):
            nx = xs + sign * step * dx
            ny = ys + sign * step * dy
            valid = (nx >= 0) & (nx < SIZE) & (ny >= 0) & (ny < SIZE)
            v = np.full(n, -1, dtype=np.int16)
            v[valid] = b16[ny[valid] * SIZE + nx[valid]]
            need = ~done
            is_me = need & (v == player)
            counts += is_me.astype(np.int32)
            stop_now = need & ~is_me
            first_non_player[stop_now] = v[stop_now]
            done |= stop_now
            if done.all():
                break
        open_ends += (first_non_player == EMPTY).astype(np.int32)
    return counts, open_ends


def get_max_window_many(board, indices, player, dx, dy, win_size=5):
    opp = other_player(player)
    indices = np.asarray(indices, dtype=np.int64)
    xs = indices % SIZE
    ys = indices // SIZE
    b16 = board.reshape(-1).astype(np.int16)
    best = np.zeros(indices.shape[0], dtype=np.int32)
    for start in range(-(win_size - 1), 1):
        cnt = np.zeros(indices.shape[0], dtype=np.int32)
        blocked = np.zeros(indices.shape[0], dtype=bool)
        for k in range(win_size):
            s = start + k
            nx = xs + s * dx
            ny = ys + s * dy
            valid = (nx >= 0) & (nx < SIZE) & (ny >= 0) & (ny < SIZE)
            v = np.full(indices.shape[0], -1, dtype=np.int16)
            v[valid] = b16[ny[valid] * SIZE + nx[valid]]
            blocked |= ~valid | (v == opp)
            cnt += ((v == player) | (s == 0)).astype(np.int32)
        cnt = np.where(blocked, 0, cnt)
        best = np.maximum(best, cnt)
    return best


def extract_features_many(board, player, indices, last_move=-1, out=None):
    board = np.asarray(board, dtype=np.uint8)
    indices = np.asarray(indices, dtype=np.int64)
    n = indices.shape[0]
    feat = np.zeros((n, FEATURE_SIZE), dtype=np.float32) if out is None else out
    if out is not None:
        feat.fill(0)
    opp = other_player(player)
    xs = indices % SIZE
    ys = indices // SIZE
    b16 = board.reshape(SIZE, SIZE).astype(np.int16)
    pad = np.pad(b16, WINDOW_RADIUS, mode="constant", constant_values=-1)

    for dy in range(-WINDOW_RADIUS, WINDOW_RADIUS + 1):
        for dx in range(-WINDOW_RADIUS, WINDOW_RADIUS + 1):
            v = pad[ys + WINDOW_RADIUS + dy, xs + WINDOW_RADIUS + dx]
            pos = (dy + WINDOW_RADIUS) * PATCH + (dx + WINDOW_RADIUS)
            is_wall = v == -1
            feat[:, pos] = (v == player).astype(np.float32)
            feat[:, PLANE_SIZE + pos] = (v == opp).astype(np.float32)
            feat[:, PLANE_SIZE * 2 + pos] = is_wall.astype(np.float32)
            if last_move >= 0:
                nx = xs + dx
                ny = ys + dy
                hit_lm = (~is_wall) & (ny * SIZE + nx == last_move)
                feat[:, PLANE_SIZE * 3 + pos] = hit_lm.astype(np.float32)

    for d, (dx, dy) in enumerate(DIRECTIONS):
        cnt, open_ends = inspect_line_many(board, indices, player, dx, dy)
        base = PLANE_FEATURES + d * 4
        feat[:, base] = cnt / 5.0
        feat[:, base + 1] = open_ends / 2.0
        feat[:, base + 2] = get_max_window_many(board, indices, player, dx, dy, 5) / 5.0
        feat[:, base + 3] = get_max_window_many(board, indices, opp, dx, dy, 5) / 5.0
    return feat


def extract_features(board, player, index, last_move=-1):
    return extract_features_many(board, player, np.array([index], dtype=np.int64), last_move)[0]


# ---------------- 规则与棋形（教师用） ----------------

def immediate_wins(board, player):
    """向量化精确计算 player 当前所有一手成五点，与暴力法完全一致。"""
    p = np.pad(board.reshape(SIZE, SIZE).astype(np.int8), 5, mode="constant", constant_values=-1)
    empty = p[5:20, 5:20] == EMPTY
    win_mask = np.zeros((SIZE, SIZE), dtype=bool)
    for dx, dy in DIRECTIONS:
        for start in range(5):
            ok = empty.copy()
            for k in range(5):
                s = k - start
                if s == 0:
                    continue
                y0 = 5 + s * dy
                x0 = 5 + s * dx
                ok &= p[y0:y0 + SIZE, x0:x0 + SIZE] == player
            win_mask |= ok
    ys, xs = np.nonzero(win_mask)
    return (xs + ys * SIZE).tolist()


def would_win(board, index, player):
    b = board.copy()
    b[index] = player
    return check_win_at(b, index)


def check_win_at(board, index):
    if board[index] not in (BLACK, WHITE):
        return False
    p = int(board[index])
    for dx, dy in DIRECTIONS:
        c, _ = inspect_line_scalar(board, index, p, dx, dy)
        if c >= 5:
            return True
    return False


def get_candidates(board, last_move=-1, radius=2):
    stones = np.nonzero(board)[0]
    if stones.size == 0:
        return [CENTER_INDEX]
    near = np.zeros(CELL_COUNT, dtype=bool)
    for idx in stones:
        x, y = to_xy(int(idx))
        for dy in range(-radius, radius + 1):
            for dx in range(-radius, radius + 1):
                nx, ny = x + dx, y + dy
                if in_bounds(nx, ny):
                    near[ny * SIZE + nx] = True
    cands = np.nonzero(near & (board == EMPTY))[0].tolist()
    return cands


def line_shape_score(count, open_ends):
    if count >= 5:
        return 1e6
    if count == 4:
        return 100000 if open_ends == 2 else (15000 if open_ends == 1 else 0)
    if count == 3:
        return 6000 if open_ends == 2 else (1000 if open_ends == 1 else 0)
    if count == 2:
        return 320 if open_ends == 2 else (80 if open_ends == 1 else 0)
    if count == 1:
        return 24 if open_ends == 2 else (6 if open_ends == 1 else 0)
    return 0


def shape_score(board, index, player):
    opp = other_player(player)
    off, dfn = [], []
    open_threes = rush_fours = open_fours = 0
    for dx, dy in DIRECTIONS:
        ca, oa = inspect_line_scalar(board, index, player, dx, dy)
        cb, ob = inspect_line_scalar(board, index, opp, dx, dy)
        off.append(line_shape_score(ca, oa))
        dfn.append(line_shape_score(cb, ob))
        if ca == 3 and oa == 2:
            open_threes += 1
        if ca == 4 and oa == 1:
            rush_fours += 1
        if ca == 4 and oa == 2:
            open_fours += 1
    off.sort(reverse=True)
    dfn.sort(reverse=True)
    offense = off[0] + off[1] * 0.6 + off[2] * 0.25 + off[3] * 0.1
    defense = dfn[0] + dfn[1] * 0.6 + dfn[2] * 0.25 + dfn[3] * 0.1
    if open_threes >= 2:
        offense += 18000
    if rush_fours >= 2 or (rush_fours >= 1 and open_threes >= 1):
        offense += 36000
    if open_fours >= 1:
        offense += 120000
    x, y = to_xy(index)
    center_bonus = max(0, 14 - (abs(x - 7) + abs(y - 7))) * 3
    return offense + defense * 0.85 + center_bonus


def teacher_move(board, player, rng=None, explore=0.0):
    wins = immediate_wins(board, player)
    if wins:
        return int(wins[0] if rng is None else wins[int(rng.integers(0, len(wins)))]), True
    opp = other_player(player)
    blocks = immediate_wins(board, opp)
    if blocks:
        scored = [(shape_score(board, b, player), b) for b in blocks]
        scored.sort(key=lambda t: -t[0])
        return int(scored[0][1]), True

    cands = get_candidates(board, -1, 2)
    scored = sorted(((shape_score(board, c, player), c) for c in cands), key=lambda t: (-t[0], t[1]))
    if rng is not None and explore > 0 and rng.random() < explore:
        pool = [c for _, c in scored[: min(5, len(scored))]]
        return int(pool[int(rng.integers(0, len(pool)))]), False

    # 教师浅层前瞻：比较前 5 个候选的对手反击风险
    best_c = scored[0][1]
    best_val = -1e18
    for base_s, c in scored[: min(5, len(scored))]:
        nxt = board.copy()
        nxt[c] = player
        opp_wins = immediate_wins(nxt, opp)
        bonus = 0.0
        if opp_wins:
            bonus -= 250000 * len(opp_wins)
        else:
            my_wins = immediate_wins(nxt, player)
            if my_wins >= 2:
                bonus += 300000
        val = base_s + bonus
        if val > best_val:
            best_val = val
            best_c = c
    return int(best_c), False


def teacher_ranked(board, player):
    """返回教师排序后的候选列表 [(score, index), ...]（已处理一手胜/必堵）。"""
    wins = immediate_wins(board, player)
    if wins:
        return [(2e6, w) for w in wins], True
    opp = other_player(player)
    blocks = immediate_wins(board, opp)
    if blocks:
        return sorted(((1.5e6 + shape_score(board, b, player), b) for b in blocks), key=lambda t: -t[0]), True
    cands = get_candidates(board, -1, 2)
    scored = sorted(((shape_score(board, c, player), c) for c in cands), key=lambda t: (-t[0], t[1]))
    refined = []
    for base_s, c in scored[: min(5, len(scored))]:
        nxt = board.copy()
        nxt[c] = player
        opp_wins = immediate_wins(nxt, opp)
        bonus = -250000 * len(opp_wins) if opp_wins else 0
        if not opp_wins and len(immediate_wins(nxt, player)) >= 2:
            bonus += 300000
        refined.append((base_s + bonus, c))
    rest = scored[5:]
    refined.sort(key=lambda t: (-t[0], t[1]))
    return refined + rest, False


def play_teacher_game(rng, max_moves=225, explore=0.14, record=True):
    board = np.zeros(CELL_COUNT, dtype=np.uint8)
    player = BLACK
    history = []
    samples = []
    last_move = -1
    for _ in range(max_moves):
        ranked, forced = teacher_ranked(board, player)
        label = ranked[0][1]
        cands = get_candidates(board, last_move, 2)
        if record:
            samples.append((board.copy(), int(player), int(last_move), int(label), cands))
        if not forced and rng.random() < explore:
            pool = [c for _, c in ranked[: min(5, len(ranked))]]
            move = int(pool[int(rng.integers(0, len(pool)))])
        else:
            move = int(label)
        board[move] = player
        history.append((move, player))
        last_move = move
        if check_win_at(board, move):
            return history, samples
        player = other_player(player)
    return history, samples


# ---------------- 模型与训练 ----------------

def init_params(rng):
    return {
        "W1": (rng.standard_normal((500, 64)) * math.sqrt(2.0 / 500)).astype(np.float32),
        "b1": np.zeros(64, dtype=np.float32),
        "W2": (rng.standard_normal((64, 64)) * math.sqrt(2.0 / 64)).astype(np.float32),
        "b2": np.zeros(64, dtype=np.float32),
        "W3": (rng.standard_normal((64, 1)) * math.sqrt(1.0 / 64)).astype(np.float32),
        "b3": np.zeros(1, dtype=np.float32),
    }


def forward_logits(params, x):
    z1 = x @ params["W1"] + params["b1"]
    a1 = np.maximum(z1, 0.0)
    z2 = a1 @ params["W2"] + params["b2"]
    a2 = np.maximum(z2, 0.0)
    out = a2 @ params["W3"] + params["b3"]
    return out, (x, z1, a1, z2, a2)


def loss_and_grads(params, x, k, target_idx):
    b = x.shape[0] // k
    flat_out, cache = forward_logits(params, x)
    logits = flat_out.reshape(b, k)
    m = logits.max(axis=1, keepdims=True)
    ex = np.exp(logits - m)
    p = ex / ex.sum(axis=1, keepdims=True)
    loss = float(-np.mean(np.log(np.maximum(p[np.arange(b), target_idx], 1e-12))))
    dl = p
    dl[np.arange(b), target_idx] -= 1.0
    dl = (dl / b).astype(np.float32).reshape(-1, 1)

    x, z1, a1, z2, a2 = cache
    l2 = 1e-5
    grads = {}
    grads["W3"] = a2.T @ dl + l2 * params["W3"]
    grads["b3"] = dl.sum(axis=0)
    dz2 = (dl @ params["W3"].T) * (z2 > 0)
    grads["W2"] = a1.T @ dz2 + l2 * params["W2"]
    grads["b2"] = dz2.sum(axis=0)
    dz1 = (dz2 @ params["W2"].T) * (z1 > 0)
    grads["W1"] = x.T @ dz1 + l2 * params["W1"]
    grads["b1"] = dz1.sum(axis=0)
    for k_name in grads:
        np.clip(grads[k_name], -5.0, 5.0, out=grads[k_name])
    return loss, grads


class Adam:
    def __init__(self, params, lr):
        self.lr = lr
        self.m = {k: np.zeros_like(v) for k, v in params.items()}
        self.v = {k: np.zeros_like(v) for k, v in params.items()}
        self.t = 0

    def step(self, params, grads):
        self.t += 1
        b1, b2, eps = 0.9, 0.999, 1e-8
        for k in params:
            g = grads[k]
            self.m[k] = b1 * self.m[k] + (1 - b1) * g
            self.v[k] = b2 * self.v[k] + (1 - b2) * (g * g)
            mh = self.m[k] / (1 - b1 ** self.t)
            vh = self.v[k] / (1 - b2 ** self.t)
            params[k] -= self.lr * mh / (np.sqrt(vh) + eps)


# D4 对称索引映射表（用基向量实测生成，确保坐标映射零误差）
def _build_sym_maps():
    syms = []
    for mirror in (False, True):
        for k in (0, 1, 2, 3):
            def fn(arr, mirror=mirror, k=k):
                a = arr
                if mirror:
                    a = np.fliplr(a)
                return np.rot90(a, k)
            idx_map = np.zeros(CELL_COUNT, dtype=np.int64)
            for i in range(CELL_COUNT):
                e = np.zeros((SIZE, SIZE), dtype=np.uint8)
                e.flat[i] = 1
                idx_map[i] = int(np.flatnonzero(fn(e).reshape(-1))[0])
            syms.append((fn, idx_map))
    return syms


SYM_TRANSFORMS = _build_sym_maps()


def make_batch(samples, batch_indices, rng, augment=True):
    xs = []
    for bi in batch_indices:
        board, player, last_move, label, cands = samples[int(bi)]
        b = board
        lm = last_move
        label_idx = label
        cand_list = list(cands)
        if augment and rng.random() < 0.5:
            s = int(rng.integers(1, len(SYM_TRANSFORMS)))
            fn, imap = SYM_TRANSFORMS[s]
            b = fn(b.reshape(SIZE, SIZE), ).reshape(-1).astype(np.uint8)
            imap_l = imap.tolist()
            label_idx = int(imap_l[label])
            cand_list = [int(imap_l[c]) for c in cand_list]
            lm = int(imap_l[last_move]) if last_move >= 0 else -1

        # 构造 K 个候选：第 0 个为教师正解，其余为混合难负例 + 随机负例
        others = [c for c in cand_list if c != label_idx]
        hard = []
        if len(others) > 3:
            scored = sorted(((shape_score(b, c, player), c) for c in others[:40]), key=lambda t: -t[0])
            hard = [c for _, c in scored[: min(10, len(scored))]]
        chosen = []
        while len(chosen) < K_CANDIDATES - 1:
            if hard and rng.random() < 0.65:
                c = hard[int(rng.integers(0, len(hard)))]
            elif others:
                c = others[int(rng.integers(0, len(others)))]
            else:
                c = label_idx
            chosen.append(c)
        full_cands = [label_idx] + chosen
        c_arr = np.array(full_cands, dtype=np.int64)
        feats = extract_features_many(b, player, c_arr, lm)
        xs.append(feats)
    return np.concatenate(xs, axis=0).astype(np.float32)


def prepare_eval_features(samples, neg_seed=999):
    neg_rng = np.random.default_rng(neg_seed)
    feats = np.zeros((len(samples), K_CANDIDATES, FEATURE_SIZE), dtype=np.float32)
    for i, (board, player, last_move, label, cands) in enumerate(samples):
        others = [c for c in cands if c != label]
        if len(others) >= K_CANDIDATES - 1:
            pick = neg_rng.choice(len(others), size=K_CANDIDATES - 1, replace=False)
            chosen = [label] + [others[int(j)] for j in pick]
        else:
            chosen = [label] + others
            while len(chosen) < K_CANDIDATES:
                chosen.append(others[int(neg_rng.integers(0, len(others)))] if others else label)
        feats[i] = extract_features_many(board, player, np.array(chosen, dtype=np.int64), last_move)
    return feats


def evaluate_val(params, val_feats):
    n = val_feats.shape[0]
    flat = val_feats.reshape(-1, FEATURE_SIZE)
    out, _ = forward_logits(params, flat)
    logits = out.reshape(n, K_CANDIDATES)
    m = logits.max(axis=1, keepdims=True)
    ex = np.exp(logits - m)
    p = ex / ex.sum(axis=1, keepdims=True)
    loss = float(-np.mean(np.log(np.maximum(p[:, 0], 1e-12))))
    top1 = float(np.mean(np.argmax(logits, axis=1) == 0))
    top3_idx = np.argsort(-logits, axis=1)[:, :3]
    top3 = float(np.mean(np.any(top3_idx == 0, axis=1)))
    return loss, top1, top3, logits


# ---------------- 量化与 GML1 导出 ----------------

def quantize_layer(w, b):
    """w shape (in, out) C-order，按输出列做对称 INT8 量化。返回 (scales, q_int8, biases, deq_w)。"""
    w32 = w.astype(np.float32)
    b32 = b.astype(np.float32).reshape(-1)
    col_max = np.max(np.abs(w32), axis=0)
    scales = np.where(col_max > 0, col_max / 127.0, 1.0).astype(np.float32)
    q = np.clip(np.round(w32 / scales[None, :]), -127, 127).astype(np.int8)
    deq = q.astype(np.float32) * scales[None, :]
    return scales, q, b32, deq


def forward_with_layer_weights(layers_deq, x):
    """layers_deq: [(w(in,out), b(out), activation), ...]"""
    a = x.astype(np.float32)
    for w, b, act in layers_deq:
        y = a @ w + b
        if act == "relu":
            y = np.maximum(y, 0.0)
        a = y
    return a


def pack_gml1(layers_quant, extra_header=None):
    """layers_quant: [{'name', 'in', 'out', 'activation', 'scales', 'q', 'bias'}]"""
    payload_parts = []
    layer_headers = []
    cursor = 0
    for lq in layers_quant:
        scales_b = np.asarray(lq["scales"], dtype="<f4").tobytes()
        q_b = np.asarray(lq["q"], dtype=np.int8).tobytes(order="C")
        bias_b = np.asarray(lq["bias"], dtype="<f4").reshape(-1).tobytes()
        out = int(lq["out"])
        n_in = int(lq["in"])
        assert len(scales_b) == 4 * out
        assert len(q_b) == n_in * out
        assert len(bias_b) == 4 * out
        sc_off = cursor
        w_off = sc_off + len(scales_b)
        b_off = w_off + len(q_b)
        cursor = b_off + len(bias_b)
        payload_parts.extend([scales_b, q_b, bias_b])
        layer_headers.append({
            "name": lq["name"],
            "in": n_in,
            "out": out,
            "activation": lq["activation"],
            "scalesOffset": sc_off,
            "scalesLength": len(scales_b),
            "weightsOffset": w_off,
            "weightsLength": len(q_b),
            "biasOffset": b_off,
            "biasLength": len(bias_b),
        })
    param_count = sum(int(lq["in"]) * int(lq["out"]) + int(lq["out"]) for lq in layers_quant)
    header = {
        "format": "GML1",
        "name": "gomoku-lite",
        "version": "1.0.0",
        "featureVersion": 1,
        "inputSize": FEATURE_SIZE,
        "parameterCount": param_count,
        "quantization": "int8-per-output-column",
        "layers": layer_headers,
        "pad": "",
    }
    if extra_header:
        header.update(extra_header)
    jb = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    while (8 + len(jb)) % 4 != 0:
        header["pad"] += "x"
        jb = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    assert (8 + len(jb)) % 4 == 0
    payload = b"".join(payload_parts)
    blob = b"GML1" + struct.pack("<I", len(jb)) + jb + payload
    assert len(blob) == 8 + len(jb) + cursor
    return blob, header


def params_to_layer_quant(params):
    specs = [("dense1", params["W1"], params["b1"], "relu"),
             ("dense2", params["W2"], params["b2"], "relu"),
             ("logits", params["W3"], params["b3"], "linear")]
    lq = []
    ldeq = []
    for name, w, b, act in specs:
        scales, q, b32, deq = quantize_layer(w, b)
        lq.append({"name": name, "in": w.shape[0], "out": w.shape[1], "activation": act,
                   "scales": scales, "q": q, "bias": b32})
        ldeq.append((deq, b32, act))
    return lq, ldeq


# ---------------- 评估 ----------------

def ai_choose(board, player, params, last_move=-1, use_protection=True):
    if use_protection:
        wins = immediate_wins(board, player)
        if wins:
            return int(wins[0]), "win"
        blocks = immediate_wins(board, other_player(player))
        if blocks:
            best_b = max(blocks, key=lambda c: shape_score(board, c, player))
            return int(best_b), "block"
    cands = get_candidates(board, last_move, 2)
    feats = extract_features_many(board, player, np.array(cands, dtype=np.int64), last_move)
    out, _ = forward_logits(params, feats)
    scores = out.reshape(-1)
    return int(cands[int(np.argmax(scores))]), "model"


def collect_tactical_positions(rng, n_target_win=100, n_target_block=100, n_target_single=100):
    win_pos, block_pos, single_pos = [], [], []
    for _ in range(3000):
        board = np.zeros(CELL_COUNT, dtype=np.uint8)
        p = BLACK
        lm = -1
        for _step in range(120):
            # 随机合法但不立即结束太快：偏向中等棋形
            cands = get_candidates(board, lm, 2)
            scored = sorted(cands, key=lambda c: -shape_score(board, c, p))
            pick_pool = scored[: min(6, len(scored))]
            mv = int(pick_pool[int(rng.integers(0, len(pick_pool)))])
            board[mv] = p
            if check_win_at(board, mv):
                break
            p = other_player(p)
            lm = mv

            my_w = immediate_wins(board, p)
            op_w = immediate_wins(board, other_player(p))
            if my_w and len(win_pos) < n_target_win:
                win_pos.append((board.copy(), int(p), int(lm), my_w))
            if (not my_w) and len(op_w) >= 1 and len(block_pos) < n_target_block:
                block_pos.append((board.copy(), int(p), int(lm), op_w))
            if (not my_w) and len(op_w) == 1 and len(single_pos) < n_target_single:
                single_pos.append((board.copy(), int(p), int(lm), op_w))
        if len(win_pos) >= n_target_win and len(block_pos) >= n_target_block and len(single_pos) >= n_target_single:
            break
    return win_pos, block_pos, single_pos


def eval_tactical(params, win_pos, block_pos, single_pos):
    # 1. 裸模型在全部合法空点上的 argmax 一手成五召回
    raw_hits = 0
    for board, p, lm, wins in win_pos:
        empties = np.nonzero(board == EMPTY)[0]
        feats = extract_features_many(board, p, empties.astype(np.int64), lm)
        out, _ = forward_logits(params, feats)
        best = int(empties[int(np.argmax(out.reshape(-1)))])
        if best in wins:
            raw_hits += 1
    raw_recall = raw_hits / max(1, len(win_pos))

    # 2. 规则保护后一手必胜通过率
    prot_win_hits = 0
    for board, p, lm, wins in win_pos:
        mv, _ = ai_choose(board, p, params, lm, use_protection=True)
        if mv in immediate_wins(board, p):
            prot_win_hits += 1
    prot_win = prot_win_hits / max(1, len(win_pos))

    # 3. 对手存在一手威胁时的封堵选点正确率
    block_hits = 0
    for board, p, lm, opp_wins in block_pos:
        mv, _ = ai_choose(board, p, params, lm, use_protection=True)
        if mv in opp_wins:
            block_hits += 1
    block_rate = block_hits / max(1, len(block_pos))

    # 4. 单威胁完全化解率：恰好封堵唯一成五点，使对手下一手无法一手成五
    single_hits = 0
    for board, p, lm, opp_wins in single_pos:
        mv, _ = ai_choose(board, p, params, lm, use_protection=True)
        nxt = board.copy()
        nxt[mv] = p
        opp_next_wins = immediate_wins(nxt, other_player(p))
        if mv == opp_wins[0] and len(opp_next_wins) == 0:
            single_hits += 1
    single_rate = single_hits / max(1, len(single_pos))
    return raw_recall, prot_win, block_rate, single_rate


def self_play_vs_untrained(params, rng, n_games=24):
    untrained = init_params(np.random.default_rng(777))
    wins = losses = draws = 0
    for g in range(n_games):
        model_color = BLACK if g % 2 == 0 else WHITE
        board = np.zeros(CELL_COUNT, dtype=np.uint8)
        p = BLACK
        lm = -1
        winner = EMPTY
        for _ in range(CELL_COUNT):
            if p == model_color:
                mv, _ = ai_choose(board, p, params, lm, use_protection=True)
            else:
                mv, _ = ai_choose(board, p, untrained, lm, use_protection=True)
            board[mv] = p
            lm = mv
            if check_win_at(board, mv):
                winner = p
                break
            p = other_player(p)
        if winner == EMPTY:
            draws += 1
        elif winner == model_color:
            wins += 1
        else:
            losses += 1
    return wins, losses, draws


def generate_student_dagger(params, rng, n_games, target_samples):
    """学生（带保护）与教师策略混合自对弈，教师标注访问到的状态。"""
    collected = []
    per_game_cap = max(30, target_samples // n_games + 8)
    for g in range(n_games):
        board = np.zeros(CELL_COUNT, dtype=np.uint8)
        p = BLACK
        lm = -1
        game_count = 0
        for _step in range(90):
            if len(collected) >= target_samples or game_count >= per_game_cap:
                break
            ranked, forced = teacher_ranked(board, p)
            label = ranked[0][1]
            cands = get_candidates(board, lm, 2)
            collected.append((board.copy(), int(p), int(lm), int(label), cands))
            game_count += 1

            # 75% 用当前学生策略（带保护）走子，25% 用教师探索走子以覆盖更多状态
            if rng.random() < 0.75:
                mv, _ = ai_choose(board, p, params, lm, use_protection=True)
            elif not forced and rng.random() < 0.3:
                pool = [c for _, c in ranked[: min(5, len(ranked))]]
                mv = int(pool[int(rng.integers(0, len(pool)))])
            else:
                mv = int(label)
            board[mv] = p
            lm = mv
            if check_win_at(board, mv):
                break
            p = other_player(p)
    return collected


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=int, default=20261225)
    parser.add_argument("--pretrain-epochs", type=int, default=3)
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--learning-rate", type=float, default=0.0035)
    parser.add_argument("--eval-games", type=int, default=24)
    args = parser.parse_args()

    t_start = time.time()
    rng = np.random.default_rng(args.seed)
    print(f"[1/6] 生成教师预训练数据 (seed={args.seed}) ...", flush=True)

    train_samples = []
    n_train_games = 230
    for g in range(n_train_games):
        _, samples = play_teacher_game(rng, explore=0.15)
        # 每局均匀抽样约 40 个状态，保证棋局阶段分布多样
        if len(samples) > 40:
            idxs = np.linspace(0, len(samples) - 1, 40).astype(int).tolist()
            samples = [samples[i] for i in sorted(set(idxs))]
        train_samples.extend(samples)

    val_samples = []
    n_val_games = 36
    for g in range(n_val_games):
        _, samples = play_teacher_game(rng, explore=0.12)
        if len(samples) > 42:
            idxs = np.linspace(0, len(samples) - 1, 42).astype(int).tolist()
            samples = [samples[i] for i in sorted(set(idxs))]
        val_samples.extend(samples)

    print(f"  预训练样本={len(train_samples)}，验证样本={len(val_samples)}", flush=True)
    val_feats = prepare_eval_features(val_samples)

    params = init_params(np.random.default_rng(args.seed + 1))
    untrained_loss, untrained_top1, _, _ = evaluate_val(params, val_feats)

    print(f"[2/6] 预训练 ({args.pretrain_epochs} epochs) ...", flush=True)
    opt = Adam(params, args.learning_rate * 1.3)
    learning_curve = []
    best_pre = {k: v.copy() for k, v in params.items()}
    best_pre_loss = float("inf")
    for ep in range(1, args.pretrain_epochs + 1):
        t0 = time.time()
        perm = rng.permutation(len(train_samples))
        losses = []
        lr_now = args.learning_rate * 1.3 * (0.85 ** (ep - 1))
        opt.lr = lr_now
        for s in range(0, len(perm), args.batch_size):
            bidx = perm[s:s + args.batch_size]
            x = make_batch(train_samples, bidx, rng, augment=True)
            loss, grads = loss_and_grads(params, x, K_CANDIDATES, np.zeros(len(bidx), dtype=np.int64))
            opt.step(params, grads)
            losses.append(loss)
        vloss, vtop1, vtop3, _ = evaluate_val(params, val_feats)
        learning_curve.append({"stage": "pretrain", "epoch": ep, "trainLoss": float(np.mean(losses)),
                               "valLoss": vloss, "valTop1": vtop1, "valTop3": vtop3})
        print(f"  pretrain ep {ep}: trainLoss={np.mean(losses):.4f} valLoss={vloss:.4f} valTop1={vtop1:.4f} ({time.time()-t0:.1f}s)", flush=True)
        if vloss < best_pre_loss:
            best_pre_loss = vloss
            best_pre = {k: v.copy() for k, v in params.items()}
    params = best_pre
    pre_loss, pre_top1, pre_top3, _ = evaluate_val(params, val_feats)

    print("[3/6] DAgger 学生自对弈 + 教师标注 ...", flush=True)
    dagger_samples = generate_student_dagger(params, rng, n_games=120, target_samples=6500)
    print(f"  DAgger 样本={len(dagger_samples)}", flush=True)
    mix_samples = list(dagger_samples)
    replay_idx = rng.choice(len(train_samples), size=min(5000, len(train_samples)), replace=False)
    for i in replay_idx:
        mix_samples.append(train_samples[int(i)])

    print(f"[4/6] DAgger 微调 ({args.epochs} epochs，混合回放样本={len(mix_samples)}) ...", flush=True)
    opt = Adam(params, args.learning_rate * 0.85)
    best_params = {k: v.copy() for k, v in params.items()}
    best_val_loss = float("inf")
    best_epoch = 0
    for ep in range(1, args.epochs + 1):
        t0 = time.time()
        perm = rng.permutation(len(mix_samples))
        losses = []
        opt.lr = args.learning_rate * 0.85 * (0.92 ** (ep - 1))
        for s in range(0, len(perm), args.batch_size):
            bidx = perm[s:s + args.batch_size]
            x = make_batch(mix_samples, bidx, rng, augment=True)
            loss, grads = loss_and_grads(params, x, K_CANDIDATES, np.zeros(len(bidx), dtype=np.int64))
            opt.step(params, grads)
            losses.append(loss)
        vloss, vtop1, vtop3, _ = evaluate_val(params, val_feats)
        learning_curve.append({"stage": "finetune", "epoch": ep, "trainLoss": float(np.mean(losses)),
                               "valLoss": vloss, "valTop1": vtop1, "valTop3": vtop3})
        print(f"  finetune ep {ep}: trainLoss={np.mean(losses):.4f} valLoss={vloss:.4f} valTop1={vtop1:.4f} ({time.time()-t0:.1f}s)", flush=True)
        if vloss <= best_val_loss:
            best_val_loss = vloss
            best_params = {k: v.copy() for k, v in params.items()}
            best_epoch = ep
    params = best_params
    float_loss, float_top1, float_top3, float_logits = evaluate_val(params, val_feats)

    print("[5/6] INT8 量化与真实指标评估 ...", flush=True)
    lq, ldeq = params_to_layer_quant(params)
    # 量化后验证指标：直接用反量化权重前向（与 JS 端 Dequantize->float32 前向一致）
    flat_val = val_feats.reshape(-1, FEATURE_SIZE)
    q_out = forward_with_layer_weights(ldeq, flat_val).reshape(len(val_samples), K_CANDIDATES)
    m = q_out.max(axis=1, keepdims=True)
    ex = np.exp(q_out - m)
    p_q = ex / ex.sum(axis=1, keepdims=True)
    quant_loss = float(-np.mean(np.log(np.maximum(p_q[:, 0], 1e-12))))
    quant_top1 = float(np.mean(np.argmax(q_out, axis=1) == 0))
    quant_top3 = float(np.mean(np.any(np.argsort(-q_out, axis=1)[:, :3] == 0, axis=1)))
    quant_max_logit_err = float(np.max(np.abs(q_out - float_logits)))

    print("  采集战术评估局面 ...", flush=True)
    win_pos, block_pos, single_pos = collect_tactical_positions(
        np.random.default_rng(args.seed + 99), n_target_win=100, n_target_block=100, n_target_single=100
    )
    raw_recall, prot_win, block_rate, single_rate = eval_tactical(params, win_pos, block_pos, single_pos)
    sp_w, sp_l, sp_d = self_play_vs_untrained(params, np.random.default_rng(args.seed + 7), n_games=args.eval_games)

    blob, header = pack_gml1(lq, {"trainingSeed": args.seed})
    sha256 = hashlib.sha256(blob).hexdigest()
    quantized_bytes = len(blob)
    parameter_count = header["parameterCount"]
    duration_s = time.time() - t_start

    # 保存浮点最佳权重供测试/复现
    np.savez("/tmp/gomoku-best-weights.npz", **params)

    model_path = ROOT / "models" / "gomoku-lite.bin"
    model_path.parent.mkdir(parents=True, exist_ok=True)
    model_path.write_bytes(blob)

    training_summary = {
        "seed": args.seed,
        "trainingSeconds": round(duration_s, 1),
        "pretrainGames": n_train_games,
        "pretrainSamples": len(train_samples),
        "daggerSamples": len(dagger_samples),
        "finetuneMixedSamples": len(mix_samples),
        "valGames": n_val_games,
        "valSamples": len(val_samples),
        "valCandidates": K_CANDIDATES,
        "untrainedTop1": untrained_top1,
        "untrainedLoss": round(untrained_loss, 4),
        "initialTop1": pre_top1,
        "initialLoss": round(pre_loss, 4),
        "floatTop1": float_top1,
        "floatTop3": float_top3,
        "floatLoss": round(float_loss, 4),
        "bestFinetuneEpoch": best_epoch,
        "quantTop1": quant_top1,
        "quantTop3": quant_top3,
        "quantLoss": round(quant_loss, 4),
        "quantMaxLogitErr": quant_max_logit_err,
        "rawWinRecall": raw_recall,
        "rawWinCount": f"{int(round(raw_recall * len(win_pos)))}/{len(win_pos)}",
        "protectedWinRate": prot_win,
        "protectedWinCount": f"{int(round(prot_win * len(win_pos)))}/{len(win_pos)}",
        "protectedBlockRate": block_rate,
        "protectedBlockCount": f"{int(round(block_rate * len(block_pos)))}/{len(block_pos)}",
        "singleThreatBlockPassRate": single_rate,
        "singleThreatBlockCount": f"{int(round(single_rate * len(single_pos)))}/{len(single_pos)}",
        "selfPlayWins": sp_w,
        "selfPlayLosses": sp_l,
        "selfPlayDraws": sp_d,
        "evalGames": args.eval_games,
    }
    model_info = {
        "parameterCount": parameter_count,
        "quantizedBytes": quantized_bytes,
        "sha256": sha256,
        "format": "GML1 (INT8 per-output-channel, float32 scales/biases)",
        "trainingSummary": training_summary,
        "learningCurve": learning_curve,
    }

    b64 = base64.b64encode(blob).decode("ascii")
    data_js = (
        "// 由 scripts/train_model.py 自动生成，内嵌量化模型以便离线 / file:// 直接使用\n"
        f"globalThis.GOMOKU_MODEL_BASE64 = {json.dumps(b64)};\n"
        f"globalThis.GOMOKU_MODEL_INFO = {json.dumps(model_info, ensure_ascii=False, indent=2)};\n"
        "if (typeof module === 'object' && module.exports) {\n"
        "  module.exports = { base64: globalThis.GOMOKU_MODEL_BASE64, info: globalThis.GOMOKU_MODEL_INFO };\n"
        "}\n"
    )
    (ROOT / "src" / "model-data.js").write_text(data_js, encoding="utf-8")
    (model_path.parent / "training-report.json").write_text(
        json.dumps({"model": model_info, "header": header}, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    # 固定 12 组棋盘特征与量化 logits 用于 JS/Python 对拍
    print("[6/6] 生成 JS/Python 对拍夹具 ...", flush=True)
    fix_rng = np.random.default_rng(424242)
    fixtures = []
    val_pick = np.linspace(0, len(val_samples) - 1, 12).astype(int).tolist()
    for i in val_pick:
        board, player, last_move, label, cands = val_samples[i]
        c_list = ([label] + [c for c in cands if c != label][:5])[:6]
        feats = np.stack([extract_features(board, player, c, last_move) for c in c_list], axis=0)
        logits = forward_with_layer_weights(ldeq, feats).reshape(-1)
        fixtures.append({
            "board": board.tolist(),
            "player": int(player),
            "lastMove": int(last_move),
            "candidates": [int(c) for c in c_list],
            "features": [[float(round(v, 7)) for v in row] for row in feats],
            "logits": [float(v) for v in logits],
        })
    (ROOT / "tests" / "fixtures").mkdir(parents=True, exist_ok=True)
    (ROOT / "tests" / "fixtures" / "model-fixtures.json").write_text(
        json.dumps({"modelSha256": sha256, "quantizedBytes": quantized_bytes, "fixtures": fixtures}, ensure_ascii=False),
        encoding="utf-8",
    )

    print("训练完成：", json.dumps(training_summary, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
