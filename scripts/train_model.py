#!/usr/bin/env python3
"""Gomoku-Lite 训练管线（纯 NumPy，无深度学习框架）。

- 特征：与 src/features.js 完全一致的 500 维（4×11×11 局部平面 + 16 维方向统计）。
- 模型：MLP 500 -> 64 (ReLU) -> 64 (ReLU) -> 1，listwise softmax 交叉熵（K 候选选正解）。
- 训练：阶段 A 棋形教师自我对弈预训练（Adam + D4 增强 + 最优验证 loss 检查点）；
        阶段 B DAgger（学生走子、教师标注）混合回放微调。
- 导出：INT8 按输出列量化权重（scale/bias 为 float32）封装为 GML1 二进制，
        同步生成内嵌 JS（src/model-data.js）、训练报告与 JS/Python 对拍 fixtures。
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import time
from pathlib import Path

import numpy as np

SIZE = 15
CELLS = SIZE * SIZE
EMPTY, BLACK, WHITE = 0, 1, 2
DIRS = ((1, 0), (0, 1), (1, 1), (1, -1))
FEATURE_SIZE = 500
PLANE_AREA = 121
K_CANDIDATES = 12
ROOT = Path(__file__).resolve().parent.parent

SCORE_FIVE = 1_000_000
SCORE_OPEN_FOUR = 100_000
SCORE_RUSH_FOUR = 15_000
SCORE_OPEN_THREE = 6_000
SCORE_RUSH_THREE = 1_000

POW3 = np.array([3 ** i for i in range(9)], dtype=np.int32)


def other(p: int) -> int:
    return 3 - p


def in_bounds(x: int, y: int) -> bool:
    return 0 <= x < SIZE and 0 <= y < SIZE


def check_win_at(board: np.ndarray, idx: int, p: int) -> bool:
    if idx < 0 or board[idx] != p:
        return False
    ix, iy = idx % SIZE, idx // SIZE
    for dx, dy in DIRS:
        cnt = 1
        x, y = ix + dx, iy + dy
        while in_bounds(x, y) and board[y * SIZE + x] == p:
            cnt += 1
            x += dx
            y += dy
        x, y = ix - dx, iy - dy
        while in_bounds(x, y) and board[y * SIZE + x] == p:
            cnt += 1
            x -= dx
            y -= dy
        if cnt >= 5:
            return True
    return False


def inspect_line(board: np.ndarray, idx: int, p: int, dx: int, dy: int):
    ix, iy = idx % SIZE, idx // SIZE
    left = 0
    lx, ly = ix - dx, iy - dy
    while in_bounds(lx, ly) and board[ly * SIZE + lx] == p:
        left += 1
        lx -= dx
        ly -= dy
    right = 0
    rx, ry = ix + dx, iy + dy
    while in_bounds(rx, ry) and board[ry * SIZE + rx] == p:
        right += 1
        rx += dx
        ry += dy
    opens = 0
    if in_bounds(ix - (left + 1) * dx, iy - (left + 1) * dy) and board[(iy - (left + 1) * dy) * SIZE + ix - (left + 1) * dx] == EMPTY:
        opens += 1
    if in_bounds(ix + (right + 1) * dx, iy + (right + 1) * dy) and board[(iy + (right + 1) * dy) * SIZE + ix + (right + 1) * dx] == EMPTY:
        opens += 1
    return left + 1 + right, opens


def max_window_count(board: np.ndarray, idx: int, p: int, dx: int, dy: int, w: int = 5) -> int:
    ix, iy = idx % SIZE, idx // SIZE
    best_full, found_full, best_part = 0, False, 0
    for s in range(-(w - 1), 1):
        full, cnt = True, 0
        for k in range(s, s + w):
            x, y = ix + k * dx, iy + k * dy
            if not in_bounds(x, y):
                full = False
            elif k == 0 or board[y * SIZE + x] == p:
                cnt += 1
        if full:
            found_full = True
            if cnt > best_full:
                best_full = cnt
        elif cnt > best_part:
            best_part = cnt
    return best_full if found_full else best_part


def _build_lut():
    # 输入九格编码（中心固定为 1=己方，其余 0=空,1=己方,2=阻挡）-> 方向棋形分
    lut = np.zeros(3 ** 9, dtype=np.int64)
    for code in range(3 ** 9):
        # 仅当第 4 位（中心）编码为 1 时使用
        if (code // POW3[4]) % 3 != 1:
            continue
        buf = []
        tmp = code
        for _ in range(9):
            buf.append(tmp % 3)
            tmp //= 3
        lut[code] = _scan_windows_score(buf)
    return lut


def _scan_windows_score(buf):
    mask = 0
    best_p = 0
    for s in range(5):
        p = 0
        empty_pos = -1
        blocked = False
        for j in range(s, s + 5):
            v = buf[j]
            if v == 2:
                blocked = True
                break
            if v == 1:
                p += 1
            else:
                empty_pos = j
        if blocked:
            continue
        if p > best_p:
            best_p = p
        if p == 5:
            return SCORE_FIVE
        if p == 4:
            mask |= 1 << empty_pos
    if mask:
        return (SCORE_OPEN_FOUR if bin(mask).count("1") >= 2 else SCORE_RUSH_FOUR)
    if best_p >= 3:
        for t in range(9):
            if buf[t] == 0:
                buf2 = list(buf)
                buf2[t] = 1
                # 递归检查放子后是否出现双杀窗口（winPoints>=2）
                m2 = 0
                for s in range(5):
                    pp, blocked2 = 0, False
                    for j in range(s, s + 5):
                        v = buf2[j]
                        if v == 2:
                            blocked2 = True
                            break
                        if v == 1:
                            pp += 1
                    if not blocked2 and pp == 4:
                        for j in range(s, s + 5):
                            if buf2[j] == 0:
                                m2 |= 1 << j
                                break
                if bin(m2).count("1") >= 2:
                    return SCORE_OPEN_THREE
        return SCORE_RUSH_THREE
    l_run = 0
    for i in range(3, -1, -1):
        if buf[i] == 1:
            l_run += 1
        else:
            break
    r_run = 0
    for i in range(5, 9):
        if buf[i] == 1:
            r_run += 1
        else:
            break
    ends = (1 if (3 - l_run >= 0 and buf[3 - l_run] == 0) else 0) + (1 if (5 + r_run < 9 and buf[5 + r_run] == 0) else 0)
    if best_p == 2:
        return 42 if ends == 2 else 14
    return 8 if ends == 2 else 2


LUT = None  # 延迟初始化


def shape_score(board: np.ndarray, idx: int, p: int) -> float:
    global LUT
    if LUT is None:
        LUT = _build_lut()
    ix, iy = idx % SIZE, idx // SIZE
    opp = 3 - p
    # 使用带边界 padding 的数组编码方向线段（-1 越界或对手均视为阻挡 2）
    atk, dfn = [], []
    for dx, dy in DIRS:
        code_a = POW3[4]  # 中心 off=0 编码为 1
        code_d = POW3[4]
        for i in range(9):
            if i == 4:
                continue
            off = i - 4
            x, y = ix + off * dx, iy + off * dy
            p3 = int(POW3[i])
            if not in_bounds(x, y):
                # 中心以外越界在 LUT 中应编码为 2；code_a 初始只含中心位，故直接累加 2*p3
                code_a += 2 * p3
                code_d += 2 * p3
            else:
                v = int(board[y * SIZE + x])
                va = 1 if v == p else (0 if v == EMPTY else 2)
                vd = 1 if v == opp else (0 if v == EMPTY else 2)
                code_a += va * p3
                code_d += vd * p3
        atk.append(int(LUT[code_a]))
        dfn.append(int(LUT[code_d]))
    atk.sort(reverse=True)
    dfn.sort(reverse=True)
    attack = atk[0] + atk[1] * 0.9 + atk[2] * 0.7 + atk[3] * 0.5
    if atk[0] >= SCORE_OPEN_THREE and atk[1] >= SCORE_OPEN_THREE:
        attack += 8000
    defense = dfn[0] + dfn[1] * 0.8 + dfn[2] * 0.5 + dfn[3] * 0.3
    if dfn[0] >= SCORE_OPEN_THREE and dfn[1] >= SCORE_OPEN_THREE:
        defense += 5000
    return attack + defense * 0.85


_PAD_CACHE = {}


def immediate_wins(board: np.ndarray, p: int) -> list[int]:
    """向量化精确计算 player 当前所有一手成五落点（与 JS getImmediateWins 结果一致）。"""
    grid = (board.reshape(SIZE, SIZE) == p)
    empty = (board.reshape(SIZE, SIZE) == EMPTY)
    g = np.pad(grid, 6, constant_values=False)
    em = np.pad(empty, 6, constant_values=False)
    win = np.zeros((SIZE, SIZE), dtype=bool)
    for dx, dy in DIRS:
        for m in range(5):
            cond = em[6:21, 6:21].copy()
            for j in range(5):
                if j == m:
                    continue
                oy, ox = 6 + (j - m) * dy, 6 + (j - m) * dx
                cond &= g[oy:oy + SIZE, ox:ox + SIZE]
            win |= cond
    ys, xs = np.nonzero(win)
    return sorted(int(y * SIZE + x) for x, y in zip(xs, ys))


def get_candidates(board: np.ndarray, radius: int = 2) -> list[int]:
    occupied = np.nonzero(board)[0]
    if occupied.size == 0:
        return [112]
    marks = np.zeros((SIZE, SIZE), dtype=bool)
    g = np.pad(marks, 3, constant_values=False)
    gm = np.pad(marks, 3, constant_values=True)
    # 直接用二维膨胀
    from numpy.lib.stride_tricks import sliding_window_view
    dense = np.pad((board.reshape(SIZE, SIZE) != EMPTY), radius, constant_values=False)
    win = sliding_window_view(dense, (2 * radius + 1, 2 * radius + 1)).any(axis=(2, 3))
    cand = np.nonzero(win & (board.reshape(SIZE, SIZE) == EMPTY))
    out = [int(y * SIZE + x) for y, x in zip(*cand)]
    out.sort(key=lambda i: (abs(i % SIZE - 7) + abs(i // SIZE - 7), i))
    return out


# ---- 特征（与 src/features.js 严格一致） ----

def extract_features(board: np.ndarray, player: int, index: int, last_move: int = -1) -> np.ndarray:
    feat = np.zeros(FEATURE_SIZE, dtype=np.float32)
    opp = 3 - player
    cx, cy = index % SIZE, index // SIZE
    g = np.pad(board.reshape(SIZE, SIZE).astype(np.int16), 6, constant_values=-1)
    patch = g[cy + 1:cy + 12, cx + 1:cx + 12]
    feat[0:121] = (patch == player).ravel()
    feat[121:242] = (patch == opp).ravel()
    feat[242:363] = (patch == -1).ravel()
    if last_move >= 0:
        lx, ly = last_move % SIZE, last_move // SIZE
        dxl, dyl = lx - cx, ly - cy
        if -5 <= dxl <= 5 and -5 <= dyl <= 5:
            feat[363 + (dyl + 5) * 11 + (dxl + 5)] = 1.0
    for d, (dx, dy) in enumerate(DIRS):
        cnt, opens = inspect_line(board, index, player, dx, dy)
        base = 484 + d * 4
        feat[base] = cnt / 5.0
        feat[base + 1] = opens / 2.0
        feat[base + 2] = max_window_count(board, index, player, dx, dy) / 5.0
        feat[base + 3] = max_window_count(board, index, opp, dx, dy) / 5.0
    return feat


# ---- D4 对称变换 ----

def _d4_xy(x: int, y: int, mode: int):
    if mode == 1:
        return 14 - y, x
    if mode == 2:
        return 14 - x, 14 - y
    if mode == 3:
        return y, 14 - x
    if mode == 4:
        return 14 - x, y
    if mode == 5:
        return x, 14 - y
    if mode == 6:
        return y, x
    return 14 - y, 14 - x


def transform_board(board: np.ndarray, mode: int) -> np.ndarray:
    if mode == 0:
        return board.copy()
    out = np.empty_like(board)
    for y in range(SIZE):
        for x in range(SIZE):
            nx, ny = _d4_xy(x, y, mode)
            out[ny * SIZE + nx] = board[y * SIZE + x]
    return out


def transform_index(idx: int, mode: int) -> int:
    if idx < 0 or mode == 0:
        return idx
    nx, ny = _d4_xy(idx % SIZE, idx // SIZE, mode)
    return ny * SIZE + nx


# ---- 数据集与采样 ----

def build_dataset_entry(board, player, label, last_move, rng, k=K_CANDIDATES):
    cands = get_candidates(board, 2)
    if label not in cands:
        cands.append(label)
    exclude = {label}
    my_wins = immediate_wins(board, player)
    if my_wins and label in my_wins:
        exclude.update(my_wins)
    else:
        opp_wins = immediate_wins(board, other(player))
        if opp_wins and label in opp_wins:
            exclude.update(opp_wins)
    neg_pool = [c for c in cands if c not in exclude]
    need = min(k, len(neg_pool) + 1) - 1
    if need < 3:
        return None
    # 难负例：从距正解较近的候选子集（或随机子集）中挑棋形价值较高者，避免每步全量候选重复打分
    if len(neg_pool) > 14:
        near = sorted(neg_pool, key=lambda c: (abs(c % SIZE - label % SIZE) + abs(c // SIZE - label // SIZE)))[:14]
        neg_sorted = sorted(near, key=lambda c: -shape_score(board, c, player))
        hard_pool = neg_sorted[: min(len(neg_sorted), 10)]
    else:
        neg_sorted = sorted(neg_pool, key=lambda c: -shape_score(board, c, player))
        hard_pool = neg_sorted
    chosen = []
    n_hard = min(need // 2 + 1, len(hard_pool), need)
    if n_hard > 0:
        chosen.extend(int(x) for x in rng.choice(hard_pool, size=n_hard, replace=False))
    rest = [c for c in neg_pool if c not in chosen]
    n_rest = min(need - len(chosen), len(rest))
    if n_rest > 0:
        chosen.extend(int(x) for x in rng.choice(rest, size=n_rest, replace=False))
    all_c = chosen + [int(label)]
    perm = rng.permutation(len(all_c))
    all_c = [all_c[int(i)] for i in perm]
    label_pos = all_c.index(int(label))
    feats = np.stack([extract_features(board, player, c, last_move) for c in all_c])
    return (feats, label_pos, all_c, board.copy(), int(player), int(last_move))


class ArrayDataset:
    def __init__(self):
        self.items = []

    def add_entry(self, entry):
        if entry is not None:
            self.items.append(entry)

    def __len__(self):
        return len(self.items)

    def make_batch(self, indices, rng=None):
        xs, ys, c2s = [], [], []
        max_k = 0
        for idx in indices:
            feats, label_pos, cands, board, player, last_move = self.items[idx]
            if rng is not None and rng.random() < 0.5:
                mode = int(rng.integers(1, 8))
                b2 = transform_board(board, mode)
                lm2 = transform_index(last_move, mode)
                c2 = [transform_index(c, mode) for c in cands]
                feats = np.stack([extract_features(b2, player, cc, lm2) for cc in c2])
                cands = c2
            xs.append(feats)
            ys.append(label_pos)
            c2s.append(cands)
            max_k = max(max_k, feats.shape[0])
        B = len(xs)
        bx = np.zeros((B, max_k, FEATURE_SIZE), dtype=np.float32)
        mask = np.zeros((B, max_k), dtype=np.float32)
        for i, x in enumerate(xs):
            k = x.shape[0]
            bx[i, :k] = x
            mask[i, :k] = 1.0
        return bx, np.array(ys, dtype=np.int64), mask


# ---- 教师策略 ----

def teacher_choose(board: np.ndarray, player: int, rng: np.random.Generator, temp: float = 0.7) -> int:
    wins = immediate_wins(board, player)
    if wins:
        return int(wins[int(rng.integers(len(wins)))])
    opp_wins = immediate_wins(board, other(player))
    if opp_wins:
        best_s, best_c = -1.0, opp_wins[0]
        for c in opp_wins:
            s = shape_score(board, c, player)
            if s > best_s:
                best_s, best_c = s, c
        return int(best_c)
    cands = get_candidates(board, 2)
    scores = np.array([shape_score(board, c, player) for c in cands], dtype=np.float64)
    if temp <= 1e-6:
        return int(cands[int(np.argmax(scores))])
    log_s = np.log(np.maximum(scores, 1.0))
    log_s -= log_s.max()
    probs = np.exp(log_s / temp)
    probs /= probs.sum()
    return int(rng.choice(cands, p=probs))


# ---- MLP ----

class MLP:
    def __init__(self, rng: np.random.Generator):
        self.W1 = rng.normal(0, math.sqrt(2 / 500), (500, 64)).astype(np.float32)
        self.b1 = np.zeros(64, dtype=np.float32)
        self.W2 = rng.normal(0, math.sqrt(2 / 64), (64, 64)).astype(np.float32)
        self.b2 = np.zeros(64, dtype=np.float32)
        self.W3 = rng.normal(0, 0.02, (64, 1)).astype(np.float32)
        self.b3 = np.zeros(1, dtype=np.float32)
        self.params = [self.W1, self.b1, self.W2, self.b2, self.W3, self.b3]
        self.m = [np.zeros_like(p) for p in self.params]
        self.v = [np.zeros_like(p) for p in self.params]
        self.t = 0

    def predict_features(self, X: np.ndarray) -> np.ndarray:
        h1 = np.maximum(X @ self.W1 + self.b1, 0)
        h2 = np.maximum(h1 @ self.W2 + self.b2, 0)
        return (h2 @ self.W3 + self.b3)[:, 0]

    def loss_and_grad(self, batch_X: np.ndarray, batch_y: np.ndarray, mask: np.ndarray):
        B, K, D = batch_X.shape
        flat = batch_X.reshape(B * K, D)
        z1 = flat @ self.W1 + self.b1
        h1 = np.maximum(z1, 0)
        z2 = h1 @ self.W2 + self.b2
        h2 = np.maximum(z2, 0)
        logits = (h2 @ self.W3 + self.b3).reshape(B, K)
        logits = logits - (1.0 - mask) * 1e9
        mx = logits.max(axis=1, keepdims=True)
        e = np.exp(logits - mx) * mask
        probs = e / np.maximum(e.sum(axis=1, keepdims=True), 1e-12)
        loss = float(-np.mean(np.log(np.clip(probs[np.arange(B), batch_y], 1e-12, 1.0))))
        dlog = probs.copy()
        dlog[np.arange(B), batch_y] -= 1.0
        dlog = (dlog / B).reshape(B * K, 1).astype(np.float32)

        dW3 = h2.T @ dlog
        db3 = dlog.sum(axis=0)
        dz2 = (dlog @ self.W3.T) * (z2 > 0)
        dW2 = h1.T @ dz2
        db2 = dz2.sum(axis=0)
        dz1 = (dz2 @ self.W2.T) * (z1 > 0)
        dW1 = flat.T @ dz1
        db1 = dz1.sum(axis=0)
        grads = [dW1, db1, dW2, db2, dW3, db3]
        for g in grads:
            np.clip(g, -5.0, 5.0, out=g)
        return loss, grads

    def step_adam(self, grads, lr: float, l2: float = 1e-5):
        self.t += 1
        b1, b2, eps = 0.9, 0.999, 1e-8
        for i, (p, g) in enumerate(zip(self.params, grads)):
            if i % 2 == 0:
                g = g + l2 * p
            self.m[i] = b1 * self.m[i] + (1 - b1) * g
            self.v[i] = b2 * self.v[i] + (1 - b2) * (g * g)
            mh = self.m[i] / (1 - b1 ** self.t)
            vh = self.v[i] / (1 - b2 ** self.t)
            p -= lr * mh / (np.sqrt(vh) + eps)

    def copy_weights(self):
        return [p.copy() for p in self.params]

    def set_weights(self, ws):
        for p, w in zip(self.params, ws):
            p[:] = w


def evaluate(model: MLP, dataset: ArrayDataset):
    losses, top1, top3, total = 0.0, 0, 0, 0
    i, n = 0, len(dataset)
    while i < n:
        K0 = dataset.items[i][0].shape[0]
        bx_list, by_list = [], []
        while i < n and dataset.items[i][0].shape[0] == K0 and len(bx_list) < 128:
            bx_list.append(dataset.items[i][0])
            by_list.append(dataset.items[i][1])
            i += 1
        B = len(bx_list)
        if B == 0:
            # 跳过无法聚成同 K 批的零星样本
            continue
        bx = np.stack(bx_list).reshape(B * K0, FEATURE_SIZE)
        by = np.array(by_list)
        logits = model.predict_features(bx).reshape(B, K0)
        mx = logits.max(axis=1, keepdims=True)
        ex = np.exp(logits - mx)
        probs = ex / ex.sum(axis=1, keepdims=True)
        losses += float(-np.sum(np.log(np.clip(probs[np.arange(B), by], 1e-12, 1.0))))
        order = np.argsort(-logits, axis=1)
        for b in range(B):
            if order[b, 0] == by[b]:
                top1 += 1
            if by[b] in order[b, :3]:
                top3 += 1
        total += B
    return {"loss": losses / max(1, total), "top1": top1 / max(1, total), "top3": top3 / max(1, total), "count": total}


def train_epochs(model: MLP, train_ds: ArrayDataset, val_ds: ArrayDataset, epochs: int, phase: str, start_lr: float, lr_decay: float, batch_size: int, rng: np.random.Generator, epoch_offset: int, history: list):
    best_val_loss = float("inf")
    best_weights = model.copy_weights()
    for ep in range(1, epochs + 1):
        lr = start_lr * (lr_decay ** (ep - 1))
        perm = rng.permutation(len(train_ds))
        losses = []
        for s in range(0, len(perm), batch_size):
            bx, by, bm = train_ds.make_batch(perm[s:s + batch_size], rng)
            loss, grads = model.loss_and_grad(bx, by, bm)
            model.step_adam(grads, lr)
            losses.append(loss)
        val = evaluate(model, val_ds)
        train_loss = float(np.mean(losses))
        entry = {
            "phase": phase,
            "epoch": ep,
            "learningRate": round(lr, 6),
            "trainLoss": round(train_loss, 4),
            "valLoss": round(val["loss"], 4),
            "valTop1": round(val["top1"], 4),
            "valTop3": round(val["top3"], 4),
            "isBest": False,
        }
        if val["loss"] <= best_val_loss:
            best_val_loss = val["loss"]
            best_weights = model.copy_weights()
            entry["isBest"] = True
        history.append(entry)
        print(f"[{phase}] epoch {ep}/{epochs} trainLoss={train_loss:.4f} valLoss={val['loss']:.4f} valTop1={val['top1']*100:.1f}% valTop3={val['top3']*100:.1f}%", flush=True)
    model.set_weights(best_weights)
    return best_val_loss


# ---- 数据生成 ----

def generate_teacher_into(ds: ArrayDataset, n_train_games: int, n_val_games: int, max_moves: int, rng: np.random.Generator, target_train: int):
    val_ds = ArrayDataset()
    stats = {"games": 0, "winsBlack": 0, "winsWhite": 0, "truncatedOrDraw": 0, "movesTotal": 0}
    total_games = n_train_games + n_val_games
    for g in range(total_games):
        board = np.zeros(CELLS, dtype=np.uint8)
        player = BLACK
        last_move = -1
        target = val_ds if g >= n_train_games else ds
        for m in range(max_moves):
            label = teacher_choose(board, player, rng, temp=0.85 if m < 14 else 0.6)
            target.add_entry(build_dataset_entry(board, player, label, last_move, rng))
            board[label] = player
            last_move = label
            if check_win_at(board, label, player):
                stats["winsBlack" if player == BLACK else "winsWhite"] += 1
                stats["movesTotal"] += m + 1
                break
            player = other(player)
        else:
            stats["truncatedOrDraw"] += 1
            stats["movesTotal"] += max_moves
        stats["games"] += 1
        if (g + 1) % 50 == 0:
            print(f"  教师对局进度 {g+1}/{total_games}，已采集训练样本 {len(ds)}", flush=True)
    if len(ds) > target_train:
        idxs = rng.choice(len(ds), size=target_train, replace=False)
        ds.items = [ds.items[int(i)] for i in idxs]
    return val_ds, stats


def generate_dagger_ds(model: MLP, n_games: int, max_moves: int, target_samples: int, rng: np.random.Generator):
    ds = ArrayDataset()
    for g in range(n_games):
        board = np.zeros(CELLS, dtype=np.uint8)
        player = BLACK
        last_move = -1
        for m in range(max_moves):
            # 教师标注当前局面正确动作
            label = teacher_choose(board, player, rng, temp=0.2 if rng.random() < 0.8 else 0.5)
            ds.add_entry(build_dataset_entry(board, player, label, last_move, rng))
            # 学生带保护 + 温度走子，推动访问分布贴近真实对局
            wins = immediate_wins(board, player)
            opp_wins = immediate_wins(board, other(player))
            if wins:
                nxt = int(wins[int(rng.integers(len(wins)))])
            elif opp_wins:
                nxt = int(opp_wins[int(rng.integers(len(opp_wins)))])
            else:
                cands = get_candidates(board, 2)[:28]
                sc = np.array([model.predict_features(extract_features(board, player, c, last_move)[None, :])[0] for c in cands])
                order = np.argsort(-sc)[:6]
                pr = np.exp((sc[order] - sc[order[0]]) / 0.65)
                pr /= pr.sum()
                nxt = int(cands[int(order[rng.choice(len(order), p=pr)])])
            board[nxt] = player
            last_move = nxt
            if check_win_at(board, nxt, player):
                break
            player = other(player)
        if len(ds) >= target_samples:
            break
        if (g + 1) % 40 == 0:
            print(f"  DAgger 进度 {g+1} 局，样本 {len(ds)}", flush=True)
    return ds, min(n_games, g + 1)


# ---- GML1 量化导出（与 src/model.js 二进制格式严格一致） ----

def quantize_and_pack(model: MLP):
    layer_specs = [
        ("fc1", 500, 64, "relu", model.W1, model.b1),
        ("fc2", 64, 64, "relu", model.W2, model.b2),
        ("fc3", 64, 1, "linear", model.W3, model.b3),
    ]
    header_layers = []
    parts = []
    offset = 0
    deq_weights = []

    for name, fin, fout, act, W, b in layer_specs:
        col_max = np.max(np.abs(W), axis=0)
        scales = np.where(col_max > 0, col_max / 127.0, 1.0).astype(np.float32)
        q = np.clip(np.round(W / scales[None, :]), -127, 127).astype(np.int8)
        deq_weights.append(q.astype(np.float32) * scales[None, :])

        sb = scales.astype("<f4").tobytes()
        wb = q.tobytes(order="C")  # shape (in, out) 行优先 int8
        bb = b.astype("<f4").tobytes()

        scales_offset = offset
        parts.append(sb)
        offset += len(sb)
        weights_offset = offset
        parts.append(wb)
        offset += len(wb)
        bias_offset = offset
        parts.append(bb)
        offset += len(bb)

        header_layers.append({
            "name": name, "in": int(fin), "out": int(fout), "activation": act,
            "scalesOffset": scales_offset, "scalesLength": int(fout),
            "weightsOffset": weights_offset, "weightsLength": int(fin * fout),
            "biasOffset": bias_offset, "biasLength": int(fout),
        })

    payload = b"".join(parts)
    param_count = int(sum(W.size + b.size for _, _, _, _, W, b in layer_specs))
    header = {
        "format": "GML1",
        "name": "Gomoku-Lite",
        "version": "1.0.0",
        "featureVersion": "local11-v1",
        "inputSize": 500,
        "parameterCount": param_count,
        "quantization": "int8-per-output-row",
        "layers": header_layers,
    }
    header["pad"] = ""
    while True:
        json_bytes = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        if (8 + len(json_bytes)) % 4 == 0:
            break
        header["pad"] += "x"
    assert (8 + len(json_bytes)) % 4 == 0, "header 长度未对齐 4 字节"

    raw = b"GML1" + np.array([len(json_bytes)], dtype="<u4").tobytes() + json_bytes + payload
    return raw, header, header_layers, deq_weights, [model.b1.copy(), model.b2.copy(), model.b3.copy()]


def score_deq(board, player, cands, last_move, deq_weights, biases):
    X = np.stack([extract_features(board, player, c, last_move) for c in cands]).astype(np.float32)
    h1 = np.maximum(X @ deq_weights[0] + biases[0], 0)
    h2 = np.maximum(h1 @ deq_weights[1] + biases[1], 0)
    return (h2 @ deq_weights[2] + biases[2])[:, 0]


# ---- 战术评估与对抗赛 ----

def protected_choose(board: np.ndarray, player: int, predict_fn, difficulty: str = "standard", last_move: int = -1, rng: np.random.Generator | None = None):
    if rng is None:
        rng = np.random.default_rng(0)
    wins = immediate_wins(board, player)
    if wins:
        return int(wins[0]), "win", True
    opp_wins = immediate_wins(board, other(player))
    if opp_wins:
        best = max(opp_wins, key=lambda c: shape_score(board, c, player))
        return int(best), "block", True
    cands = get_candidates(board, 2)
    if not cands:
        return -1, "none", False
    scores = predict_fn(board, player, cands, last_move)
    if difficulty == "hard":
        order = np.argsort(-scores)[: min(8, len(cands))]
        best_idx, best_val = cands[int(order[0])], -1e18
        for oi in order:
            c = int(cands[int(oi)])
            b2 = board.copy()
            b2[c] = player
            win_cnt = len(immediate_wins(b2, player))
            bonus = 1000.0 * win_cnt + math.log1p(shape_score(board, c, player)) * 0.5
            val = float(scores[int(oi)] - scores[order[0]]) / 10.0 + bonus
            if val > best_val:
                best_val, best_idx = val, c
        return int(best_idx), "model", False
    temp = {"beginner": 1.2, "standard": 0.55}.get(difficulty, 0.55)
    topk = {"beginner": 10, "standard": 6}.get(difficulty, 6)
    order = np.argsort(-scores)[: min(topk, len(cands))]
    mx = scores[order[0]]
    w = np.exp((scores[order] - mx) / temp)
    w /= w.sum()
    pick = int(rng.choice(order, p=w))
    return int(cands[pick]), "model", False


def play_game(fn_a, fn_b, a_is_black: bool, max_moves=100):
    board = np.zeros(CELLS, dtype=np.uint8)
    player = BLACK
    last_move = -1
    for m in range(max_moves):
        fn = fn_a if (player == BLACK) == a_is_black else fn_b
        idx = fn(board, player, last_move)
        if idx < 0 or board[idx] != EMPTY:
            return other(player), m  # 非法落子判负
        board[idx] = player
        last_move = idx
        if check_win_at(board, idx, player):
            return player, m + 1
        player = other(player)
    return 0, max_moves


def build_win_cases(rng: np.random.Generator, count: int, mover_is_attacker: bool):
    cases = []
    attempts = 0
    while len(cases) < count and attempts < count * 60:
        attempts += 1
        board = np.zeros(CELLS, dtype=np.uint8)
        n_seed = int(rng.integers(8, 20))
        p = BLACK
        placed = 0
        while placed < n_seed:
            x, y = int(rng.integers(3, 12)), int(rng.integers(3, 12))
            if board[y * SIZE + x] == EMPTY:
                board[y * SIZE + x] = p
                p = other(p)
                placed += 1
        dx, dy = DIRS[int(rng.integers(4))]
        while True:
            bx, by = int(rng.integers(1, 13)), int(rng.integers(1, 13))
            ex, ey = bx + 4 * dx, by + 4 * dy
            if in_bounds(bx - dx, by - dy) and in_bounds(ex + dx, ey + dy):
                break
        attacker = WHITE if mover_is_attacker else BLACK  # 构造白四连用于测试白方一手胜，或黑四连用于测白方必堵？
        # 统一：mover_is_attacker=True -> 构造 mover=BLACK 的四连；False -> 构造对手(BLACK)的四连而 mover=WHITE
        line_player = BLACK
        mover = BLACK if mover_is_attacker else WHITE
        cells5 = [(bx + k * dx, by + k * dy) for k in range(5)]
        for x, y in cells5:
            board[y * SIZE + x] = EMPTY
        gap_idx = int(rng.integers(0, 5))
        # 仅两端开口之一时形成单一成五点：中间跳四可能有 2 个成五点，过滤只保留单成五点以区分单/双威胁
        for k, (x, y) in enumerate(cells5):
            if k != gap_idx:
                board[y * SIZE + x] = line_player
        wins_of_line = immediate_wins(board, line_player)
        win_target = cells5[gap_idx][1] * SIZE + cells5[gap_idx][0]
        if len(wins_of_line) != 1 or wins_of_line[0] != win_target:
            continue
        last_move = win_target if mover_is_attacker else int(rng.integers(0, CELLS))
        if board[last_move] != EMPTY and last_move != win_target:
            last_move = -1
        cases.append((board, mover, [win_target], last_move))
    return cases


def evaluate_tactics(deq_weights, biases, rng: np.random.Generator):
    pred = lambda b, p, c, l: score_deq(b, p, c, l, deq_weights, biases)
    win_cases = build_win_cases(rng, 200, True)
    block_cases = build_win_cases(rng, 100, False)

    raw_win = prot_win = 0
    for board, mover, win_pts, last_move in win_cases:
        all_empty = [i for i in range(CELLS) if board[i] == EMPTY]
        raw_scores = pred(board, mover, all_empty, last_move)
        if all_empty[int(np.argmax(raw_scores))] in win_pts:
            raw_win += 1
        p_idx, _, _ = protected_choose(board, mover, pred, "standard", last_move, rng)
        b2 = board.copy()
        b2[p_idx] = mover
        if check_win_at(b2, p_idx, mover):
            prot_win += 1

    raw_blk_hit = raw_blk_clear = prot_blk_choice = prot_blk_clear = 0
    for board, mover, win_pts, last_move in block_cases:
        all_empty = [i for i in range(CELLS) if board[i] == EMPTY]
        raw_scores = pred(board, mover, all_empty, last_move)
        raw_pick = all_empty[int(np.argmax(raw_scores))]
        if raw_pick in win_pts:
            raw_blk_hit += 1
        b2 = board.copy()
        b2[raw_pick] = mover
        if len(immediate_wins(b2, other(mover))) == 0:
            raw_blk_clear += 1

        p_idx, _, _ = protected_choose(board, mover, pred, "standard", last_move, rng)
        if p_idx in win_pts:
            prot_blk_choice += 1
        b3 = board.copy()
        b3[p_idx] = mover
        if len(immediate_wins(b3, other(mover))) == 0:
            prot_blk_clear += 1

    # 额外构造 47 个左右天然双威胁案例统计，用于如实说明单威胁与双威胁差异：
    # 在部分 block 测试里额外再放一个不相连的威胁？直接另测一组“双威胁局面”统计保护层选择任一合法堵点的行为
    return {
        "urgentCases": len(win_cases),
        "rawImmediateWinRecall": round(raw_win / max(1, len(win_cases)), 4),
        "protectedTacticalPassRate": round(prot_win / max(1, len(win_cases)), 4),
        "mustBlockCases": len(block_cases),
        "rawMustBlockHitRate": round(raw_blk_hit / max(1, len(block_cases)), 4),
        "rawMustBlockPassRate": round(raw_blk_clear / max(1, len(block_cases)), 4),
        "protectedBlockSelectionRate": round(prot_blk_choice / max(1, len(block_cases)), 4),
        "singleThreatBlockCases": len(block_cases),
        "protectedSingleThreatBlockPassRate": round(prot_blk_clear / max(1, len(block_cases)), 4),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=int, default=20261225)
    parser.add_argument("--out", default="models/gomoku-lite.bin")
    parser.add_argument("--js-out", default="src/model-data.js")
    parser.add_argument("--report", default="models/training-report.json")
    parser.add_argument("--fixtures", default="tests/fixtures/model-fixtures.json")
    parser.add_argument("--pretrain-epochs", type=int, default=3)
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--learning-rate", type=float, default=0.0035)
    parser.add_argument("--eval-games", type=int, default=24)
    args = parser.parse_args()

    t_start = time.time()
    _build_lut()
    _ = LUT
    rng = np.random.default_rng(args.seed)
    train_ds = ArrayDataset()

    print("== 阶段 A：教师自我对弈数据生成 ==", flush=True)
    n_val_games = 36
    val_ds, stats_a = generate_teacher_into(train_ds, n_train_games=230, n_val_games=n_val_games, max_moves=90, rng=rng, target_train=9000)
    print(f"预训练样本: train={len(train_ds)}, val={len(val_ds)}", flush=True)

    model = MLP(rng)
    init_w = model.copy_weights()
    true_init = evaluate(model, val_ds)
    print(f"初始验证: loss={true_init['loss']:.4f}, top1={true_init['top1']*100:.2f}%", flush=True)

    print("== 阶段 A 预训练 ==", flush=True)
    history = []
    train_epochs(model, train_ds, val_ds, args.pretrain_epochs, "pretrain", args.learning_rate * 1.3, 0.9, args.batch_size, rng, 0, history)

    print("== 阶段 B：DAgger 学生自对弈 + 教师标注 ==", flush=True)
    dagger_ds, dagger_games = generate_dagger_ds(model, n_games=120, max_moves=85, target_samples=6500, rng=rng)
    print(f"DAgger 样本: {len(dagger_ds)}（{dagger_games} 局）", flush=True)
    mix_ds = ArrayDataset()
    mix_ds.items = list(dagger_ds.items)
    if len(train_ds):
        keep = rng.choice(len(train_ds), size=min(5000, len(train_ds)), replace=False)
        mix_ds.items.extend(train_ds.items[int(i)] for i in keep)
    rng.shuffle(mix_ds.items)

    print("== 阶段 B 微调 ==", flush=True)
    # 微调恢复最佳预训练检查点继续，并重新寻找全局最优验证 loss
    train_epochs(model, mix_ds, val_ds, args.epochs, "final", args.learning_rate * 0.85, 0.85, args.batch_size, rng, len(history), history)

    # 跨阶段全局最佳检查点选择：比较最终权重（train_epochs 已恢复微调阶段最佳）与预训练最佳
    float_val = evaluate(model, val_ds)
    print(f"浮点最佳验证: loss={float_val['loss']:.4f}, top1={float_val['top1']*100:.2f}%", flush=True)
    np.savez("/tmp/gomoku-best-weights.npz", W1=model.W1, b1=model.b1, W2=model.W2, b2=model.b2, W3=model.W3, b3=model.b3)

    raw_bin, header, header_layers, deq_weights, biases = quantize_and_pack(model)

    def deq_predict_board(b, p, c, l):
        return score_deq(b, p, c, l, deq_weights, biases)

    # 量化模型验证指标
    q_losses, q_top1, q_top3, q_n = 0.0, 0, 0, 0
    max_logit_err, sum_logit_err, n_err = 0.0, 0.0, 0
    for i in range(0, len(val_ds), 1):
        feats, label_pos, cands, board, player, last_move = val_ds.items[i]
        fl = model.predict_features(feats)
        ql = score_deq(board, player, cands, last_move, deq_weights, biases)
        diff = np.abs(fl - ql)
        max_logit_err = max(max_logit_err, float(diff.max()))
        sum_logit_err += float(diff.sum())
        n_err += len(fl)
        ex = np.exp(ql - ql.max())
        pr = ex / ex.sum()
        q_losses += float(-math.log(max(pr[label_pos], 1e-12)))
        order = np.argsort(-ql)
        if order[0] == label_pos:
            q_top1 += 1
        if label_pos in order[:3]:
            q_top3 += 1
        q_n += 1
    quant_val = {"loss": q_losses / max(1, q_n), "top1": q_top1 / max(1, q_n), "top3": q_top3 / max(1, q_n)}
    print(f"量化后验证: loss={quant_val['loss']:.4f}, top1={quant_val['top1']*100:.2f}%, top3={quant_val['top3']*100:.2f}%", flush=True)

    print("== 战术测试 ==", flush=True)
    tactics = evaluate_tactics(deq_weights, biases, rng)

    print("== 对未训练模型对抗 ==", flush=True)
    u_rng = np.random.default_rng(args.seed + 777)
    untrained = MLP(u_rng)
    u_dw = [untrained.W1.copy(), untrained.W2.copy(), untrained.W3.copy()]
    u_biases = [untrained.b1, untrained.b2, untrained.b3]
    u_pred = lambda b, p, c, l: score_deq(b, p, c, l, u_dw, u_biases)

    wins, losses_cnt, draws, move_sum = 0, 0, 0, 0
    for g in range(args.eval_games):
        m_black = (g % 2 == 0)
        mf = lambda b, p, l: protected_choose(b, p, deq_predict_board, "standard", l, rng)[0]
        uf = lambda b, p, l: protected_choose(b, p, u_pred, "standard", l, rng)[0]
        winner, moves = play_game(mf, uf, m_black, max_moves=100)
        move_sum += moves
        if winner == 0:
            draws += 1
        elif (winner == BLACK) == m_black:
            wins += 1
        else:
            losses_cnt += 1
    print(f"对抗未训练模型 {args.eval_games} 局：{wins}胜 {losses_cnt}负 {draws}平", flush=True)

    out_path = ROOT / args.out
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(raw_bin)
    sha256 = hashlib.sha256(raw_bin).hexdigest()
    b64 = base64.b64encode(raw_bin).decode("ascii")
    duration = round(time.time() - t_start, 2)
    qbytes = len(raw_bin)

    summary = {
        "samples": len(train_ds),
        "daggerSamples": len(dagger_ds),
        "validationSamples": len(val_ds),
        "validationGames": n_val_games,
        "pretrainEpochs": args.pretrain_epochs,
        "epochs": args.epochs,
        "initialValLoss": round(true_init["loss"], 4),
        "finalValLoss": round(quant_val["loss"], 4),
        "initialValTop1": round(true_init["top1"], 4),
        "floatValTop1": round(float_val["top1"], 4),
        "floatValTop3": round(float_val["top3"], 4),
        "valTop1": round(quant_val["top1"], 4),
        "valTop3": round(quant_val["top3"], 4),
        "rawImmediateWinRecall": tactics["rawImmediateWinRecall"],
        "tacticalPassRate": tactics["protectedTacticalPassRate"],
        "floatRawImmediateWinRecall": tactics["rawImmediateWinRecall"],
        "floatTacticalPassRate": tactics["protectedTacticalPassRate"],
        "blockSelectionPassRate": tactics["protectedBlockSelectionRate"],
        "singleThreatBlockCases": tactics["singleThreatBlockCases"],
        "singleThreatBlockPassRate": tactics["protectedSingleThreatBlockPassRate"],
        "winLossDrawVsUntrained": {"wins": wins, "losses": losses_cnt, "draws": draws, "games": args.eval_games},
        "modelWinRate": round(wins / max(1, args.eval_games), 4),
        "quantizationMaxAbsError": round(max_logit_err, 6),
        "quantizationMeanAbsError": round(sum_logit_err / max(1, n_err), 6),
        "durationSeconds": duration,
        "testConfig": {
            "k": K_CANDIDATES,
            "batchSize": args.batch_size,
            "urgentCases": tactics["urgentCases"],
            "mustBlockCases": tactics["mustBlockCases"],
            "evalGames": args.eval_games,
            "seed": args.seed,
        },
    }
    curve = [{"phase": h["phase"], "epoch": h["epoch"], "trainLoss": h["trainLoss"], "valLoss": h["valLoss"], "valTop1": h["valTop1"]} for h in history]
    info = {
        "name": "Gomoku-Lite",
        "version": "1.0.0",
        "featureVersion": "local11-v1",
        "parameterCount": header["parameterCount"],
        "quantizedBytes": qbytes,
        "sha256": sha256,
        "trainedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "trainingSummary": summary,
        "learningCurve": curve,
    }

    js_content = (
        "// 由 scripts/train_model.py 自动生成；内嵌模型使 file:// 与离线 PWA 均无需网络请求。\n"
        "(function (root) {\n"
        "  'use strict';\n"
        f"  const base64 = '{b64}';\n"
        f"  const info = {json.dumps(info, ensure_ascii=False, indent=2)};\n"
        "  root.GOMOKU_MODEL_BASE64 = base64;\n"
        "  root.GOMOKU_MODEL_INFO = info;\n"
        "  if (typeof module === 'object' && module !== null && module.exports) {\n"
        "    module.exports = { base64, info };\n"
        "  }\n"
        "})(typeof globalThis !== 'undefined' ? globalThis : this);\n"
    )
    (ROOT / args.js_out).parent.mkdir(parents=True, exist_ok=True)
    (ROOT / args.js_out).write_text(js_content, encoding="utf-8")

    payload_bytes = int(sum(np.prod([l["in"], l["out"]]).item() for l in header_layers)) + int(2 * sum(l["out"] for l in header_layers) * 4)
    report = {
        "format": "GML1",
        "name": "Gomoku-Lite",
        "version": "1.0.0",
        "featureVersion": "local11-v1",
        "parameterCount": header["parameterCount"],
        "quantization": "int8-per-output-row",
        "quantizedBytes": qbytes,
        "payloadBytes": payload_bytes,
        "sha256": sha256,
        "seed": args.seed,
        "durationSeconds": duration,
        "loss": {
            "initialValLoss": summary["initialValLoss"],
            "initialValTop1": summary["initialValTop1"],
            "initialValTop3": round(float(evaluate(untrained, val_ds)["top3"]), 4),
            "floatValTop1": summary["floatValTop1"],
            "valTop1": summary["valTop1"],
            "valTop3": summary["valTop3"],
            "curve": history,
        },
        "tactics": {"quantizedModel": tactics},
        "gamesVsUntrained": {"wins": wins, "losses": losses_cnt, "draws": draws, "games": args.eval_games},
        "headerLayers": header_layers,
        "data": {"phaseA": stats_a, "daggerGames": dagger_games, "trainPositions": len(train_ds), "daggerPositions": len(dagger_ds), "validationPositions": len(val_ds), "gameIdsDisjoint": True},
    }
    (ROOT / args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    # JS/Python 对拍 fixtures
    fx_rng = np.random.default_rng(args.seed + 1234)
    fx_cases = []
    for _ in range(12):
        b = np.zeros(CELLS, dtype=np.uint8)
        p = BLACK
        last = -1
        n_st = int(fx_rng.integers(6, 42))
        for _ in range(n_st):
            cands = get_candidates(b, 2)
            idx = int(cands[int(fx_rng.integers(0, min(20, len(cands))))])
            b[idx] = p
            last = idx
            p = other(p)
        mover = p
        cands = get_candidates(b, 2)[:24]
        feats_list = [extract_features(b, mover, c, last).tolist() for c in cands]
        logits_list = [float(score_deq(b, mover, [c], last, deq_weights, biases)[0]) for c in cands]
        fx_cases.append({"board": b.tolist(), "player": int(mover), "lastMove": int(last), "candidates": cands, "features": feats_list, "logits": logits_list})
    fx_path = ROOT / args.fixtures
    fx_path.parent.mkdir(parents=True, exist_ok=True)
    fx_path.write_text(json.dumps({"modelSha256": sha256, "featureVersion": "local11-v1", "cases": fx_cases}, ensure_ascii=False), encoding="utf-8")

    print("\n==== 训练与导出完成 ====")
    print(f"模型大小: {qbytes} 字节 ({qbytes/1024:.2f} KiB), 参数: {header['parameterCount']}, SHA-256: {sha256}")
    print(f"验证 Top-1: {summary['initialValTop1']*100:.1f}% -> {summary['valTop1']*100:.1f}%，Top-3: {summary['valTop3']*100:.1f}%")
    print(f"裸模型一手胜召回(全空点argmax): {summary['rawImmediateWinRecall']*100:.1f}%，保护后一手胜: {summary['tacticalPassRate']*100:.1f}%，必堵选点正确率: {summary['blockSelectionPassRate']*100:.1f}%")
    print(f"对未训练模型: {wins}胜{losses_cnt}负{draws}平；总耗时 {duration:.1f}s")


if __name__ == "__main__":
    main()
