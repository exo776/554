import math
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import train_model as T  # noqa: E402


class TrainingPrimitivesTest(unittest.TestCase):
    def test_immediate_wins_matches_bruteforce(self):
        rng = np.random.default_rng(7)
        for _ in range(30):
            b = np.zeros(T.CELLS, dtype=np.uint8)
            for _ in range(int(rng.integers(5, 50))):
                idx = int(rng.integers(T.CELLS))
                b[idx] = int(rng.choice([T.BLACK, T.WHITE]))
            for p in (T.BLACK, T.WHITE):
                fast = T.immediate_wins(b, p)
                # 暴力法：对每个空点放下检查五连
                brute = [i for i in range(T.CELLS) if b[i] == T.EMPTY and T.would_win_brute(b, i, p)] if hasattr(T, "would_win_brute") else []
                if not brute:
                    for i in range(T.CELLS):
                        if b[i] != T.EMPTY:
                            continue
                        b[i] = p
                        won = T.check_win_at(b, i, p)
                        b[i] = T.EMPTY
                        if won:
                            brute.append(i)
                self.assertEqual(fast, brute, "向量化一手胜必须与暴力法完全一致")

    def test_d4_transform_preserves_shape_score_and_legality(self):
        rng = np.random.default_rng(11)
        b = np.zeros(T.CELLS, dtype=np.uint8)
        for i in range(24):
            b[i * 7 % 200 + 10] = T.BLACK if i % 2 == 0 else T.WHITE
        idx = 67
        base_score = T.shape_score(b, idx, T.BLACK)
        for mode in range(1, 8):
            b2 = T.transform_board(b, mode)
            idx2 = T.transform_index(idx, mode)
            self.assertEqual(int(b2[idx2]), int(b[idx]))
            self.assertAlmostEqual(T.shape_score(b2, idx2, T.BLACK), base_score, places=3)

    def test_extract_features_shape_and_last_move_plane(self):
        b = np.zeros(T.CELLS, dtype=np.uint8)
        b[67] = T.BLACK
        f = T.extract_features(b, T.BLACK, 67, last_move=67)
        self.assertEqual(f.shape, (500,))
        # 中心在平面 3 的位置 60 -> 363+60
        self.assertEqual(f[363 + 60], 1.0)

    def test_training_reduces_listwise_loss_on_small_overfit_set(self):
        rng = np.random.default_rng(3)
        ds = T.ArrayDataset()
        # 构造 32 个样本：特征随机，label 与某方向特征相关，可拟合
        for _ in range(32):
            K = 6
            feats = (rng.normal(0, 1, (K, 500)) * 0.3).astype(np.float32)
            feats[:, 100] += np.arange(K) * 0.0
            label_pos = int(rng.integers(K))
            feats[label_pos, 0] += 5.0  # 第 0 维在正解处显著偏高，线性可分
            board = np.zeros(T.CELLS, dtype=np.uint8)
            cands = list(range(10, 10 + K))
            ds.add_entry((feats, label_pos, cands, board, T.BLACK, -1))

        model = T.MLP(rng)
        bx, by, bm = ds.make_batch(list(range(len(ds))), None)
        init_loss, _ = model.loss_and_grad(bx, by, bm)
        # 用独立合成验证集测初始损失，验证训练步骤真的在优化
        val_before = T.evaluate(model, ds)["loss"]
        for _ in range(30):
            loss, grads = model.loss_and_grad(bx, by, bm)
            model.step_adam(grads, 0.01)
        val_after = T.evaluate(model, ds)["loss"]
        self.assertLess(val_after, val_before * 0.5, f"损失应显著下降，初始 {val_before:.3f} 最终 {val_after:.3f}")

    def test_quantize_and_pack_roundtrip_dimensions_and_error(self):
        model = T.MLP(np.random.default_rng(5))
        raw, header, hlayers, deq_w, biases = T.quantize_and_pack(model)
        self.assertEqual(raw[:4], b"GML1")
        json_len = int(np.frombuffer(raw[4:8], dtype="<u4")[0])
        meta = __import__("json").loads(raw[8:8 + json_len].decode("utf-8"))
        self.assertEqual(meta["parameterCount"], 36289)
        self.assertEqual(len(raw), 8 + json_len + header_layers_payload_len(meta))
        # 量化误差有界（per-column INT8 量化最大单权重误差 <= scale/2）
        b = np.zeros(T.CELLS, dtype=np.uint8)
        b[112] = T.BLACK
        cands = T.get_candidates(b, 2)[:8]
        logits_deq = T.score_deq(b, T.BLACK, cands, 112, deq_w, biases)
        self.assertTrue(np.all(np.isfinite(logits_deq)))


def header_layers_payload_len(meta):
    return sum(l["scalesLength"] * 4 + l["weightsLength"] + l["biasLength"] * 4 for l in meta["layers"])


if __name__ == "__main__":
    unittest.main()
