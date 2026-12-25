import json
import struct
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import train_model as tm  # noqa: E402


class TestTrainingPrimitives(unittest.TestCase):
    def random_board(self, rng, lo=8, hi=80):
        b = np.zeros(225, dtype=np.uint8)
        n = int(rng.integers(lo, hi))
        pos = rng.choice(225, size=n, replace=False)
        b[pos[: n // 2]] = 1
        b[pos[n // 2:]] = 2
        return b

    def test_immediate_wins_vectorized_matches_bruteforce(self):
        rng = np.random.default_rng(2026)
        for _ in range(25):
            b = self.random_board(rng)
            for p in (1, 2):
                vec = sorted(tm.immediate_wins(b, p))
                brute = []
                for i in range(225):
                    if b[i] == 0:
                        b[i] = p
                        if tm.check_win_at(b, i):
                            brute.append(i)
                        b[i] = 0
                self.assertEqual(vec, sorted(brute))

    def test_features_vectorized_matches_scalar(self):
        rng = np.random.default_rng(77)
        for _ in range(20):
            b = self.random_board(rng, 2, 70)
            p = int(rng.choice([1, 2]))
            idx = int(rng.choice(np.where(b == 0)[0]))
            lm = int(rng.choice(np.where(b != 0)[0]))
            vec = tm.extract_features(b, p, idx, lm)
            self.assertEqual(vec.shape, (500,))
            self.assertEqual(vec.dtype, np.float32)

            # 用标量原语逐项核对 4 个平面与 16 个附加特征
            ref = np.zeros(500, dtype=np.float32)
            opp = tm.other_player(p)
            cx, cy = idx % 15, idx // 15
            for dy in range(-5, 6):
                for dx in range(-5, 6):
                    pos = (dy + 5) * 11 + (dx + 5)
                    nx, ny = cx + dx, cy + dy
                    if not tm.in_bounds(nx, ny):
                        ref[242 + pos] = 1
                    else:
                        v = int(b[ny * 15 + nx])
                        if v == p:
                            ref[pos] = 1
                        elif v == opp:
                            ref[121 + pos] = 1
                        if ny * 15 + nx == lm:
                            ref[363 + pos] = 1
            for d, (dx, dy) in enumerate(tm.DIRECTIONS):
                cnt, oe = tm.inspect_line_scalar(b, idx, p, dx, dy)
                base = 484 + d * 4
                ref[base] = cnt / 5
                ref[base + 1] = oe / 2
                ref[base + 2] = tm.get_max_window_scalar(b, idx, p, dx, dy, 5) / 5
                ref[base + 3] = tm.get_max_window_scalar(b, idx, opp, dx, dy, 5) / 5
            np.testing.assert_array_equal(vec, ref)

    def test_quantize_layer_per_column_bounds(self):
        rng = np.random.default_rng(5)
        w = rng.standard_normal((50, 7)).astype(np.float32) * np.array([0.1, 5, 1, 2, 0.01, 3, 0.5], dtype=np.float32)
        b = rng.standard_normal(7).astype(np.float32)
        scales, q, b32, deq = tm.quantize_layer(w, b)
        self.assertEqual(q.dtype, np.int8)
        self.assertEqual(q.shape, (50, 7))
        self.assertEqual(scales.shape, (7,))
        self.assertTrue(np.all(scales > 0))
        self.assertTrue(np.all(q >= -127) and np.all(q <= 127))
        for o in range(7):
            err = np.max(np.abs(w[:, o] - deq[:, o]))
            self.assertLessEqual(err, scales[o] * 0.5 + 1e-6)
        np.testing.assert_array_equal(b32, b)

    def test_pack_gml1_layout_and_alignment(self):
        rng = np.random.default_rng(8)
        specs = [
            {"name": "l1", "w": rng.standard_normal((10, 4)).astype(np.float32), "b": np.array([1, -2, 3, -4], dtype=np.float32), "act": "relu"},
            {"name": "l2", "w": rng.standard_normal((4, 1)).astype(np.float32), "b": np.array([0.25], dtype=np.float32), "act": "linear"},
        ]
        lq = []
        for s in specs:
            sc, q, b32, _ = tm.quantize_layer(s["w"], s["b"])
            lq.append({"name": s["name"], "in": s["w"].shape[0], "out": s["w"].shape[1], "activation": s["act"], "scales": sc, "q": q, "bias": b32})
        blob, _ = tm.pack_gml1(lq, {"note": "测试对齐"})
        self.assertEqual(blob[:4], b"GML1")
        (jlen,) = struct.unpack("<I", blob[4:8])
        self.assertEqual((8 + jlen) % 4, 0)
        header = json.loads(blob[8:8 + jlen].decode("utf-8"))
        base = 8 + jlen
        cursor = 0
        for l in header["layers"]:
            self.assertEqual(l["scalesOffset"], cursor)
            self.assertEqual(l["weightsOffset"], cursor + l["scalesLength"])
            self.assertEqual(l["biasOffset"], l["weightsOffset"] + l["weightsLength"])
            self.assertEqual(l["scalesLength"], 4 * l["out"])
            self.assertEqual(l["weightsLength"], l["in"] * l["out"])
            cursor = l["biasOffset"] + l["biasLength"]
        self.assertEqual(len(blob), base + cursor)

    def test_d4_symmetry_maps_are_permutations(self):
        self.assertEqual(len(tm.SYM_TRANSFORMS), 8)
        for fn, imap in tm.SYM_TRANSFORMS:
            self.assertEqual(sorted(imap.tolist()), list(range(225)))
            b = self.random_board(np.random.default_rng(1), 15, 40).reshape(15, 15)
            tb = fn(b)
            self.assertEqual(int(tb.sum()), int(b.sum()))


if __name__ == "__main__":
    unittest.main()
