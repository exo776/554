#!/usr/bin/env python3
"""Unit tests for the pure NumPy Gomoku-Lite training and export pipeline."""

import hashlib
import json
import math
import os
import struct
import sys
import unittest

os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("MKL_NUM_THREADS", "2")

import numpy as np  # noqa: E402

TEST_DIR = os.path.dirname(os.path.abspath(__file__))
WORKSPACE = os.path.dirname(TEST_DIR)
SCRIPT_PATH = os.path.join(WORKSPACE, "scripts", "train_model.py")

import importlib.util  # noqa: E402

_spec = importlib.util.spec_from_file_location("train_model", SCRIPT_PATH)
tm = importlib.util.module_from_spec(_spec)
sys.modules["train_model"] = tm
_spec.loader.exec_module(tm)


def idx(x, y):
    return y * 15 + x


class TestConstantsAndFeatures(unittest.TestCase):
    def test_constants_and_parameter_count(self):
        self.assertEqual(tm.INPUT_SIZE, 500)
        self.assertEqual(tm.PATCH_RADIUS, 5)
        self.assertEqual(tm.PATCH_SIZE, 11)
        self.assertEqual(tm.BOARD_SIZE, 15)
        self.assertEqual(tm.DIRECTIONS, ((1, 0), (0, 1), (1, 1), (1, -1)))
        params = tm.init_params(7)
        total = sum(int(v.size) for v in params.values())
        self.assertEqual(total, 36289)
        self.assertEqual(params["W1"].shape, (64, 500))
        self.assertEqual(params["b1"].shape, (64,))
        self.assertEqual(params["W2"].shape, (64, 64))
        self.assertEqual(params["b2"].shape, (64,))
        self.assertEqual(params["W3"].shape, (1, 64))
        self.assertEqual(params["b3"].shape, (1,))
        for v in params.values():
            self.assertEqual(v.dtype, np.float32)

    def test_empty_center_features(self):
        board = np.zeros(225, dtype=np.int8)
        f = tm.extract_features(board, 1, 112, -1)
        self.assertEqual(f.shape, (500,))
        self.assertEqual(f.dtype, np.float32)
        planes = f[:484].reshape(4, 11, 11)
        np.testing.assert_array_equal(planes[0], 0.0)
        np.testing.assert_array_equal(planes[1], 0.0)
        np.testing.assert_array_equal(planes[2], 0.0)
        np.testing.assert_array_equal(planes[3], 0.0)
        self.assertAlmostEqual(float(f[484]), 0.0, places=6)
        self.assertAlmostEqual(float(f[485]), 1.0, places=6)
        self.assertAlmostEqual(float(f[486]), 0.0, places=6)
        self.assertAlmostEqual(float(f[487]), 0.0, places=6)
        for k in range(4):
            self.assertAlmostEqual(float(f[488 + k]), 1.0 / 9.0, places=6)
            self.assertAlmostEqual(float(f[492 + k]), 1.0, places=6)
            self.assertAlmostEqual(float(f[496 + k]), 1.0 / 5.0, places=6)

    def test_corner_planes_oob_last_move_and_5x5_denominator(self):
        board = np.zeros(225, dtype=np.int8)
        board[idx(1, 0)] = 1  # own stone, also last_move
        board[idx(0, 2)] = 2  # opponent stone inside 5x5
        board[idx(2, 2)] = 2  # corner of 5x5 neighborhood
        player = 1
        last_move = idx(1, 0)
        f = tm.extract_features(board, player, 0, last_move)
        planes = f[:484].reshape(4, 11, 11)
        for p in range(4):
            for dy in range(-5, 6):
                for dx in range(-5, 6):
                    bx, by = 0 + dx, 0 + dy
                    cell = planes[p, dy + 5, dx + 5]
                    if p == 2:
                        expected = 1.0 if (bx < 0 or bx >= 15 or by < 0 or by >= 15) else 0.0
                    elif bx < 0 or bx >= 15 or by < 0 or by >= 15:
                        expected = 0.0
                    elif p == 0:
                        expected = 1.0 if board[by * 15 + bx] == 1 else 0.0
                    elif p == 1:
                        expected = 1.0 if board[by * 15 + bx] == 2 else 0.0
                    else:
                        expected = 1.0 if by * 15 + bx == last_move else 0.0
                    self.assertEqual(cell, expected, (p, dx, dy))
        # 5x5 around (0,0) excluding center has x in 0..2, y in 0..2 minus (0,0): 8 cells.
        self.assertAlmostEqual(float(f[484]), 3.0 / 225.0, places=6)
        self.assertAlmostEqual(float(f[485]), 0.0, places=6)
        self.assertAlmostEqual(float(f[486]), 1.0 / 8.0, places=6)
        self.assertAlmostEqual(float(f[487]), 2.0 / 8.0, places=6)

    def test_last_move_at_candidate_center_plane3(self):
        board = np.zeros(225, dtype=np.int8)
        f = tm.extract_features(board, 2, 0, 0)
        planes = f[:484].reshape(4, 11, 11)
        self.assertEqual(planes[3, 5, 5], 1.0)
        self.assertEqual(planes[3].sum(), 1.0)
        f_neg = tm.extract_features(board, 2, 0, -1)
        self.assertEqual(float(f_neg[:484].reshape(4, 11, 11)[3].sum()), 0.0)

    def test_line_count_open_ends_no_truncation_and_window_cap(self):
        board = np.zeros(225, dtype=np.int8)
        # 7 contiguous black stones, query occupied middle cell (dx*0): count=7 > 5.
        for x in range(3, 10):
            board[idx(x, 5)] = 1
        q = idx(6, 5)
        f = tm.extract_features(board, 1, q, -1)
        self.assertAlmostEqual(float(f[488]), 7.0 / 9.0, places=6)
        self.assertAlmostEqual(float(f[492]), 1.0, places=6)  # both outer ends empty
        self.assertAlmostEqual(float(f[496]), 1.0, places=6)  # max window capped at 5

        # Boundary openEnds: stones x=0,1,2 and empty candidate at x=3 -> left end OOB, right end empty.
        b2 = np.zeros(225, dtype=np.int8)
        for x in (0, 1, 2):
            b2[idx(x, 3)] = 1
        f2 = tm.extract_features(b2, 1, idx(3, 3), -1)
        self.assertAlmostEqual(float(f2[488]), 4.0 / 9.0, places=6)
        self.assertAlmostEqual(float(f2[492]), 0.5, places=6)
        # Opponent stone closing the right end -> openEnds = 0.
        b2[idx(4, 3)] = 2
        f3 = tm.extract_features(b2, 1, idx(3, 3), -1)
        self.assertAlmostEqual(float(f3[492]), 0.0, places=6)

    def test_jump_four_count_vs_max_window_and_short_diagonal(self):
        board = np.zeros(225, dtype=np.int8)
        for x in (2, 3, 5, 6):
            board[idx(x, 7)] = 1  # 1 1 _ 1 1 with gap at x=4
        q = idx(4, 7)
        self.assertTrue(tm.would_win(board, q, 1))
        f = tm.extract_features(board, 1, q, -1)
        # Placing at the single hole bridges both pairs -> contiguous run of 5, openEnds=2.
        self.assertAlmostEqual(float(f[488]), 5.0 / 9.0, places=6)
        self.assertAlmostEqual(float(f[492]), 1.0, places=6)
        self.assertAlmostEqual(float(f[496]), 5.0 / 5.0, places=6)

        # count (contiguous run) differs from maxWindow when stones are separated by >1 gap:
        # stones at x=1,2 and x=5, candidate x=3 -> leftRun=2, rightRun=0 (x=4 empty) -> count=3,
        # but window x=1..5 sees player at 1,2,5 plus candidate 3 -> maxWindow=4.
        b_gap = np.zeros(225, dtype=np.int8)
        for x in (1, 2, 5):
            b_gap[idx(x, 4)] = 1
        fg = tm.extract_features(b_gap, 1, idx(3, 4), -1)
        self.assertAlmostEqual(float(fg[488]), 3.0 / 9.0, places=6)
        self.assertAlmostEqual(float(fg[496]), 4.0 / 5.0, places=6)

        corner = np.zeros(225, dtype=np.int8)
        fc = tm.extract_features(corner, 1, idx(0, 14), -1)
        # Direction k=2 is (1,1): from (0,14) only the candidate itself is in bounds.
        self.assertAlmostEqual(float(fc[496 + 2]), 1.0 / 5.0, places=6)
        self.assertEqual(float(tm.get_max_window_count(corner, idx(0, 14), 1, 1, 1)), 1)
        self.assertAlmostEqual(float(tm.get_max_window_count(board, q, 1, 1, 0)), 5.0, places=6)

    def test_batch_features_match_single_reference_on_random_boards(self):
        rng = np.random.default_rng(42)
        for trial in range(6):
            board = np.zeros(225, dtype=np.int8)
            cells = rng.choice(225, size=int(rng.integers(0, 120)), replace=False)
            for j, c in enumerate(cells):
                board[c] = 1 + (j % 2)
            empties = np.flatnonzero(board == 0).tolist()
            sample = [int(rng.choice(empties)) for _ in range(min(16, len(empties)))]
            if not sample:
                sample = [0, 224]
            last_move = int(rng.choice([-1, 0, 14, 224, int(cells[0]) if len(cells) else -1]))
            player = 1 + (trial % 2)
            batch = tm.extract_features_batch(board, player, sample, last_move)
            self.assertEqual(batch.shape, (len(sample), 500))
            for row, c in zip(batch, sample):
                single = tm.extract_features(board, player, c, last_move)
                np.testing.assert_allclose(row, single, atol=1e-6, rtol=0)
            # Explicit slow loop check of direction features on 2 candidates.
            for c in sample[:2]:
                row = tm.extract_features(board, player, c, last_move)
                for k, (dx, dy) in enumerate(tm.DIRECTIONS):
                    mc = tm.get_max_window_count(board, c, player, dx, dy)
                    self.assertAlmostEqual(float(row[496 + k]), mc / 5.0, places=5)


class TestRulesAndD4(unittest.TestCase):
    def test_check_win_and_would_win_non_destructive(self):
        board = np.zeros(225, dtype=np.int8)
        for x in range(2, 7):
            board[idx(x, 3)] = 1
        line = tm.check_win_at(board, idx(4, 3), 1)
        self.assertIsNotNone(line)
        self.assertEqual(len(line), 5)
        self.assertIsNone(tm.check_win_at(board, idx(4, 3), 2))
        self.assertIsNone(tm.check_win_at(board, idx(7, 3), 1))
        board6 = board.copy()
        board6[idx(7, 3)] = 1
        self.assertEqual(len(tm.check_win_at(board6, idx(4, 3), 1)), 6)

        b = np.zeros(225, dtype=np.int8)
        for x in (3, 4, 5, 6):
            b[idx(x, 10)] = 2
        snap = b.copy()
        self.assertTrue(tm.would_win(b, idx(2, 10), 2))
        self.assertTrue(tm.would_win(b, idx(7, 10), 2))
        self.assertFalse(tm.would_win(b, idx(2, 10), 1))
        self.assertFalse(tm.would_win(b, idx(3, 10), 2))
        self.assertFalse(tm.would_win(b, -1, 2))
        self.assertFalse(tm.would_win(b, 225, 2))
        np.testing.assert_array_equal(b, snap)

    def test_get_immediate_wins_matches_bruteforce(self):
        rng = np.random.default_rng(99)
        for _ in range(20):
            board = np.zeros(225, dtype=np.int8)
            # Build clustered stones so 4-in-row threats frequently exist.
            cx, cy = int(rng.integers(3, 12)), int(rng.integers(3, 12))
            pts = []
            for dx in range(-4, 5):
                for dy in range(-4, 5):
                    x, y = cx + dx, cy + dy
                    if 0 <= x < 15 and 0 <= y < 15 and rng.random() < 0.45:
                        pts.append(idx(x, y))
            rng.shuffle(pts)
            for j, p in enumerate(pts[: int(rng.integers(10, 45))]):
                board[p] = 1 + (j % 2)
            for player in (1, 2):
                fast = tm.get_immediate_wins(board, player)
                brute = [i for i in range(225) if tm.would_win(board, i, player)]
                self.assertEqual(fast, brute)
                self.assertEqual(fast, sorted(set(fast)))

    def test_get_candidates_semantics(self):
        empty = np.zeros(225, dtype=np.int8)
        self.assertEqual(tm.get_candidates(empty), [112])
        board = np.zeros(225, dtype=np.int8)
        board[0] = 1
        cands = tm.get_candidates(board, radius=2)
        expected = []
        for y in range(0, 3):
            for x in range(0, 3):
                if board[idx(x, y)] == 0:
                    expected.append(idx(x, y))
        expected.sort(key=lambda i: (abs(i % 15 - 7) + abs(i // 15 - 7), i))
        self.assertEqual(cands, expected)
        for c in cands:
            self.assertEqual(board[c], 0)
            self.assertLessEqual(max(abs(c % 15 - 0), abs(c // 15 - 0)), 2)

    def test_d4_preserves_wins_legality_and_bijection(self):
        self.assertEqual(len({tm.d4_index(i, s) for s in range(8) for i in [1]}), 8)
        self.assertEqual(len({tm.d4_index(i, s) for s in range(8) for i in [0]}), 4)
        perms = []
        for s in range(8):
            p = [tm.d4_index(i, s) for i in range(225)]
            self.assertEqual(len(set(p)), 225)
            perms.append(tuple(p))
        self.assertEqual(len(set(perms)), 8)

        board = np.zeros(225, dtype=np.int8)
        # A diagonal five and extra scattered stones.
        for k in range(5):
            board[idx(1 + k, 2 + k)] = 1
        rng = np.random.default_rng(1234)
        other = rng.choice([i for i in range(225) if board[i] == 0], size=30, replace=False)
        for j, c in enumerate(other):
            board[c] = 2 if j % 2 == 0 else 1
        last_move = idx(3, 4)
        empties = [i for i in range(225) if board[i] == 0]

        for s in range(8):
            nb, nidx, nlast = tm.d4_transform(board, s, last_move=last_move, indices=empties[:20])
            self.assertEqual(len(nb), 225)
            self.assertEqual(nlast, tm.d4_index(last_move, s))
            self.assertEqual(list(nidx), [tm.d4_index(c, s) for c in empties[:20]])
            for old in range(225):
                new = tm.d4_index(old, s)
                self.assertEqual(nb[new], board[old])
            self.assertIsNotNone(tm.check_win_at(nb, tm.d4_index(idx(3, 4), s), 1))
            for c in empties[:30]:
                self.assertEqual(nb[tm.d4_index(c, s)], 0)
                self.assertEqual(tm.would_win(nb, tm.d4_index(c, s), 2), tm.would_win(board, c, 2))


class TestTeacherAndSubset(unittest.TestCase):
    def test_immediate_win_distribution_support_and_subset(self):
        board = np.zeros(225, dtype=np.int8)
        for x in (3, 4, 5, 6):
            board[idx(x, 5)] = 1  # winning at x=2 (77) and x=7 (82)
        own_wins = tm.get_immediate_wins(board, 1)
        self.assertEqual(own_wins, [77, 82])
        rng = np.random.default_rng(5)
        cands = tm.select_candidate_subset(board, 1, k=12, last_move=-1, rng=rng)
        self.assertEqual(len(cands), 12)
        self.assertEqual(len(set(cands)), 12)
        for u in own_wins:
            self.assertIn(u, cands)
        p = tm.teacher_distribution(board, 1, cands, -1, rng=rng)
        self.assertAlmostEqual(float(p.sum()), 1.0, places=10)
        self.assertTrue(np.all(p >= 0))
        for j, c in enumerate(cands):
            if c in own_wins:
                self.assertGreater(p[j], 0.0)
            else:
                self.assertEqual(float(p[j]), 0.0)

    def test_must_block_distribution_support(self):
        board = np.zeros(225, dtype=np.int8)
        for x in (4, 5, 6, 7):
            board[idx(x, 9)] = 2  # white threatens at x=3 (138) and x=8 (143)
        # Scatter a few isolated black stones (no black immediate win).
        for pos in (0, 30, 210, 224):
            board[pos] = 1
        self.assertEqual(tm.get_immediate_wins(board, 1), [])
        opp_wins = tm.get_immediate_wins(board, 2)
        self.assertEqual(opp_wins, [138, 143])
        rng = np.random.default_rng(6)
        cands = tm.select_candidate_subset(board, 1, k=12, last_move=-1, rng=rng)
        for u in opp_wins:
            self.assertIn(u, cands)
        p = tm.teacher_distribution(board, 1, cands, -1, rng=rng)
        self.assertAlmostEqual(float(p.sum()), 1.0, places=10)
        for j, c in enumerate(cands):
            self.assertAlmostEqual(float(p[j]), 1.0 / len(opp_wins) if c in opp_wins else 0.0, places=10)

    def test_normal_distribution_and_double_threat_bonus(self):
        rng = np.random.default_rng(77)
        board = np.zeros(225, dtype=np.int8)
        for x, y, pl in [(7, 7, 1), (8, 7, 1), (6, 8, 2), (5, 6, 2), (9, 9, 1), (3, 3, 2)]:
            board[idx(x, y)] = pl
        cands = [idx(6, 7), idx(9, 7), idx(7, 8), idx(4, 4), idx(10, 10), idx(2, 11), 0, 224]
        p = tm.teacher_distribution(board, 1, cands, -1, rng=rng)
        self.assertEqual(p.shape, (len(cands),))
        self.assertTrue(np.all(p >= 0))
        self.assertAlmostEqual(float(p.sum()), 1.0, places=10)
        self.assertTrue(np.all(p > 0.0))  # 4% uniform smoothing

        # Cross of two horizontal/vertical threes that makes double threats:
        # Stones at (5,7),(6,7) and (7,5),(7,6): playing (7,7) gives 4 in both lines? Use double-open-three -> four next.
        # Construct an immediate double-win move: (3,7),(4,7),(5,7) and (7,4),(7,5),(7,6) -> candidate (7,7)? Distance on row too far.
        # Direct double threat: black at (2,7),(3,7),(5,7)? Playing (6,7) makes 3... instead use two 4-lines crossing:
        dt = np.zeros(225, dtype=np.int8)
        # Candidate (7,7): horizontal neighbors x=4,5,6 and x=8 gives after placing at (7,7): 4..8 length5 already.
        # Better: candidate (6,6) creates two separate open fours in row and col? Place 3 stones on each side offset:
        # Row y=6: x=3,4,5 and x=8? Put stones so placing at (6,6) makes four with gap each side.
        dt[idx(4, 6)] = 1
        dt[idx(5, 6)] = 1
        dt[idx(7, 6)] = 1  # placing at x=6 -> 4,5,6,7 contiguous 4 (two ends x=3, x=8) -> open four = double win points!
        dt[idx(6, 4)] = 1
        dt[idx(6, 5)] = 1
        dt[idx(6, 7)] = 1  # placing at y=6 -> vertical 4,5,6,7 open four too -> >=2 immediate winning points
        # Avoid own immediate win before move: 4,5,7 has gap at 6 so no 4-in-row yet.
        self.assertEqual(tm.get_immediate_wins(dt, 1), [])
        weak = idx(13, 13)
        cands2 = [idx(6, 6), weak]
        p2 = tm.teacher_distribution(dt, 1, cands2, -1, rng=rng)
        self.assertGreater(p2[0], p2[1])

    def test_fast_threat_bonus_matches_bruteforce_after_move(self):
        rng = np.random.default_rng(321)
        for _ in range(25):
            board = np.zeros(225, dtype=np.int8)
            # Cluster stones to create rich jump/double-threat patterns without pre-existing wins.
            cx, cy = int(rng.integers(3, 12)), int(rng.integers(3, 12))
            for _s in range(22):
                x = cx + int(rng.integers(-3, 4))
                y = cy + int(rng.integers(-3, 4))
                if 0 <= x < 15 and 0 <= y < 15 and board[idx(x, y)] == 0:
                    pl = int(rng.choice([1, 2]))
                    board[idx(x, y)] = pl
                    if tm.check_win_at(board, idx(x, y), pl) is not None:
                        board[idx(x, y)] = 0
            player = 1
            own_wins = tm.get_immediate_wins(board, player)
            cands = [int(c) for c in np.flatnonzero(board == 0)[:20].tolist()]
            scores_threat = tm._compute_shape_scores(board, player, cands, threat_bonus=True)
            scores_plain = tm._compute_shape_scores(board, player, cands, threat_bonus=False)
            bl = board.tolist()
            for c, st, sp in zip(cands, scores_threat, scores_plain):
                has_bonus = bool(st >= sp + tm.DOUBLE_THREAT_BONUS - 1.0)
                # Brute force immediate wins after placing (count all when own_wins empty, else only check >=2 when total)
                after = list(bl)
                after[c] = player
                cnt_all = sum(1 for i in range(225) if after[i] == 0 and tm._would_win_py(after, i, player))
                if not own_wins:
                    self.assertEqual(has_bonus, cnt_all >= 2, (c, cnt_all, st, sp))


class TestTrainingAndQuantization(unittest.TestCase):
    def test_backprop_reduces_loss_and_matches_finite_difference(self):
        rng = np.random.default_rng(2024)
        B, K = 12, 8
        X = rng.normal(0, 1, size=(B, K, 500)).astype(np.float32)
        # Structured learnable target depending on a fixed linear readout of the inputs.
        probe = rng.normal(0, 0.2, size=(500,)).astype(np.float32)
        score = X @ probe
        e = np.exp(score - score.max(axis=1, keepdims=True))
        target = (e / e.sum(axis=1, keepdims=True)).astype(np.float32)

        params = tm.init_params(123)
        loss0, grads = tm.loss_and_gradients(params, X, target, l2=1e-5)
        # Finite-difference gradient check on a few parameters (small L2 to keep comparisons clean).
        l2 = 1e-4
        _, grads = tm.loss_and_gradients(params, X, target, l2=l2)
        eps = 1e-4
        checked = 0
        for key in ("W1", "W2", "W3", "b1", "b3"):
            flat = params[key].ravel()
            gflat = grads[key].ravel()
            for pos in [0, int(flat.size // 2), int(flat.size - 1)]:
                orig = float(flat[pos])
                flat[pos] = orig + eps
                lp, _ = tm.loss_and_gradients(params, X, target, l2=l2)
                flat[pos] = orig - eps
                lm, _ = tm.loss_and_gradients(params, X, target, l2=l2)
                flat[pos] = orig
                num = (lp - lm) / (2 * eps)
                ana = float(gflat[pos])
                self.assertLess(abs(num - ana), max(5e-4, 0.01 * abs(num)), (key, pos, num, ana))
                checked += 1
        self.assertGreaterEqual(checked, 15)

        opt = tm.AdamOptimizer(params, learning_rate=0.01, clip_norm=5.0)
        losses = [loss0]
        for _ in range(80):
            loss, grads = tm.loss_and_gradients(params, X, target, l2=1e-5)
            opt.step(grads)
            losses.append(loss)
        self.assertLess(losses[-1], 0.5 * loss0, (loss0, losses[-1]))
        self.assertTrue(all(math.isfinite(l) for l in losses))

    def test_training_restores_best_validation_checkpoint(self):
        rng = np.random.default_rng(3210)
        X_train = rng.normal(0, 0.6, size=(24, 4, 500)).astype(np.float32)
        Y_train = np.eye(4, dtype=np.float32)[rng.integers(0, 4, size=24)]
        X_val = rng.normal(0, 0.6, size=(64, 4, 500)).astype(np.float32)
        probe = rng.normal(0, 1, size=500).astype(np.float32)
        logits = X_val @ probe
        exp = np.exp(logits - logits.max(axis=1, keepdims=True))
        Y_val = (exp / exp.sum(axis=1, keepdims=True)).astype(np.float32)

        params = tm.init_params(55)
        opt = tm.AdamOptimizer(params, learning_rate=0.03, clip_norm=5.0)
        history = tm.run_training_epochs(
            params, X_train, Y_train, X_val, Y_val, opt,
            epochs=45, batch_size=8, l2=0.0, lr_decay=1.0,
            shuffle_rng=np.random.default_rng(7), phase_name="overfit-test",
        )
        best_entry = min(history, key=lambda row: row["valLoss"])
        self.assertLess(best_entry["valLoss"], history[-1]["valLoss"] + 1e-6)
        restored_loss, _, _ = tm.evaluate_model_loss(params, X_val, Y_val, l2=0.0)
        self.assertAlmostEqual(restored_loss, best_entry["valLoss"], places=5)

    def test_tactical_metrics_separate_block_selection_from_double_threats(self):
        # 局面1：白棋在 x=2..5 有四个连子 -> 只有一个堵点 (1,7) 或 (6,7)? 用两端一封制造单威胁。
        single = np.zeros(225, dtype=np.int8)
        for x in range(2, 6):
            single[idx(x, 7)] = 2
        single[idx(1, 7)] = 1  # 唯一一手成五点 x=6

        # 局面2：两组互不相干的四连 -> 两个不同的一手成五点，不可能一手全部消除。
        double = np.zeros(225, dtype=np.int8)
        for x in range(2, 6):
            double[idx(x, 2)] = 2
            double[idx(x, 12)] = 2
        double[idx(1, 2)] = 1
        double[idx(1, 12)] = 1

        params = tm.init_params(12)
        # 直接传入单威胁+双威胁两组，避免随机夹具造成歧义。
        metrics = tm.evaluate_tactics(params, [], [(single, 1, -1), (double, 1, -1)], k=12)
        self.assertEqual(metrics["protectedBlockSelectionRate"], 1.0)
        self.assertEqual(metrics["singleThreatBlockCases"], 1)
        self.assertEqual(metrics["protectedSingleThreatBlockPassRate"], 1.0)
        self.assertEqual(metrics["protectedMustBlockPassRate"], 0.5)

    def test_quantization_gml1_roundtrip_and_logits(self):
        params = tm.init_params(99)
        params["W1"][3, :] = 0.0  # zero row must use scale 1.0
        params["W2"][5, :] = 0.0
        metadata = {"trainTop1": 0.42, "tag": "unit-test"}
        blob = tm.pack_model_binary(params, metadata=metadata)
        self.assertEqual(blob[:4], b"GML1")
        (hlen,) = struct.unpack("<I", blob[4:8])
        header = json.loads(blob[8 : 8 + hlen].decode("utf-8"))
        self.assertEqual(header["format"], "GML1")
        self.assertEqual(header["name"], "Gomoku-Lite")
        self.assertEqual(header["featureVersion"], "local11-v1")
        self.assertEqual(header["inputSize"], 500)
        self.assertEqual(header["hidden1"], 64)
        self.assertEqual(header["hidden2"], 64)
        self.assertEqual(header["outputSize"], 1)
        self.assertEqual(header["parameterCount"], 36289)
        self.assertEqual(header["quantization"], "int8-per-output-row")
        self.assertEqual(header["metadata"]["tag"], "unit-test")

        payload = blob[8 + hlen :]
        self.assertEqual([l["name"] for l in header["layers"]], ["fc1", "fc2", "fc3"])
        prev_end = 0
        expected_shapes = [(500, 64), (64, 64), (64, 1)]
        for layer, (nin, nout) in zip(header["layers"], expected_shapes):
            self.assertEqual(layer["in"], nin)
            self.assertEqual(layer["out"], nout)
            self.assertEqual(layer["scalesOffset"], prev_end)
            self.assertEqual(layer["scalesLength"], nout)
            self.assertEqual(layer["weightsOffset"], prev_end + 4 * nout)
            self.assertEqual(layer["weightsLength"], nin * nout)
            self.assertEqual(layer["biasOffset"], layer["weightsOffset"] + nin * nout)
            self.assertEqual(layer["biasLength"], nout)
            prev_end = layer["biasOffset"] + 4 * nout
        self.assertEqual(prev_end, len(payload))

        layers, parsed_header = tm.parse_model_binary(blob)
        self.assertEqual(parsed_header["parameterCount"], 36289)
        self.assertEqual(len(layers), 3)
        shapes = [(64, 500), (64, 64), (1, 64)]
        keys = ["W1", "W2", "W3"]
        bkeys = ["b1", "b2", "b3"]
        manual_W = []
        manual_b = []
        for layer, shp, wk, bk in zip(layers, shapes, keys, bkeys):
            W = layer["W"]
            b = layer["b"]
            self.assertEqual(W.shape, shp)
            self.assertEqual(b.shape, (shp[0],))
            self.assertEqual(W.dtype, np.float32)
            self.assertEqual(b.dtype, np.float32)
            # Independent quantization computation.
            row_max = np.max(np.abs(params[wk]), axis=1)
            scale = np.where(row_max > 0, row_max / 127.0, 1.0).astype(np.float32)
            q = np.clip(np.round(params[wk] / scale[:, None]), -127, 127).astype(np.int8)
            W_manual = q.astype(np.float32) * scale[:, None]
            np.testing.assert_allclose(W, W_manual, atol=1e-6, rtol=1e-5)
            np.testing.assert_array_equal(b, params[bk])
            manual_W.append(W_manual)
            manual_b.append(params[bk].copy())

        self.assertEqual(float(np.max(np.abs(layers[0]["W"][3]))), 0.0)

        rng = np.random.default_rng(11)
        X3 = rng.normal(size=(4, 12, 500)).astype(np.float32)
        logits = tm.forward_logits(layers, X3)
        self.assertEqual(logits.shape, (4, 12))
        # Manual forward with independent manual dequantized weights.
        h = np.maximum(X3.reshape(-1, 500) @ manual_W[0].T + manual_b[0], 0.0)
        h = np.maximum(h @ manual_W[1].T + manual_b[1], 0.0)
        manual_logits = (h @ manual_W[2].T + manual_b[2]).reshape(4, 12)
        self.assertLess(float(np.max(np.abs(logits - manual_logits))), 1e-4)

        X2 = rng.normal(size=(20, 500)).astype(np.float32)
        l2 = tm.forward_logits(layers, X2)
        self.assertEqual(l2.shape, (20,))
        # Float params dict forward should be close to quantized forward.
        fl = tm.forward_logits(params, X2)
        self.assertEqual(fl.shape, (20,))
        self.assertLess(float(np.max(np.abs(fl - l2))), 0.05)

    def test_js_artifact_info_fields_and_fixtures_structure(self):
        params = tm.init_params(5)
        blob = tm.pack_model_binary(params, metadata={})
        layers, _ = tm.parse_model_binary(blob)
        fixtures = tm.build_fixtures(layers)
        self.assertEqual(fixtures["format"], "GML1")
        self.assertEqual(fixtures["featureVersion"], "local11-v1")
        self.assertEqual(fixtures["inputSize"], 500)
        self.assertEqual(len(fixtures["cases"]), 12)
        seen_names = set()
        for case in fixtures["cases"]:
            self.assertNotIn(case["name"], seen_names)
            seen_names.add(case["name"])
            self.assertEqual(len(case["board"]), 225)
            self.assertTrue(all(v in (0, 1, 2) for v in case["board"]))
            self.assertIn(case["player"], (1, 2))
            self.assertIsInstance(case["lastMove"], int)
            self.assertEqual(len(case["candidates"]), 8)
            self.assertEqual(len(case["candidates"]), len(set(case["candidates"])))
            for c in case["candidates"]:
                self.assertTrue(0 <= c < 225)
                self.assertEqual(case["board"][c], 0)
            self.assertEqual(len(case["features"]), len(case["candidates"]))
            self.assertEqual(len(case["logits"]), len(case["candidates"]))
            for feat in case["features"]:
                self.assertEqual(len(feat), 500)
            # Logits in fixture must come from dequantized (round-tripped) model.
            b2 = np.asarray(case["board"], dtype=np.int8)
            f_check = np.stack([tm.extract_features(b2, case["player"], c, case["lastMove"]) for c in case["candidates"]])
            lg = tm.forward_logits(layers, f_check)
            np.testing.assert_allclose(np.asarray(case["logits"]), lg, atol=1e-4, rtol=0)
        # Compact JSON serialization stays well below 1 MB.
        text = json.dumps(fixtures, separators=(",", ":"))
        self.assertLess(len(text.encode("utf-8")), 1024 * 1024)
        self.assertIsInstance(hashlib.sha256(blob).hexdigest(), str)


if __name__ == "__main__":
    unittest.main()
