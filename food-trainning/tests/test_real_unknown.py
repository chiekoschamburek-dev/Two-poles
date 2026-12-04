import numpy as np
import pytest

from tools.train_real_unknown import check_unknown_eval_holdout, real_split_without_gold, split_unknown_pool


def test_unknown_checkpoint_validation_is_a_disjoint_holdout_from_training_pool():
    original = np.arange(20, dtype=np.float32).reshape(10, 2)
    pool = np.concatenate([original, original[:4]])
    train, validation = split_unknown_pool(pool, seed=42)

    assert len(validation) == 2
    assert len(train) == 8
    assert not ({tuple(row) for row in train} & {tuple(row) for row in validation})
    np.testing.assert_array_equal(validation, split_unknown_pool(pool, seed=42)[1])
    check_unknown_eval_holdout(pool, np.array([[24, 25]], dtype=np.float32))
    with pytest.raises(ValueError, match="disjoint"):
        check_unknown_eval_holdout(pool, validation[:1])


@pytest.mark.parametrize("split", ["train", "val", "test"])
def test_real_domain_splits_exclude_gold_original_and_augmentations(split):
    features = np.broadcast_to(np.arange(4)[:, None], (4, 1536))
    labels = np.eye(4)
    cache = {
        f"real_{split}_keys": np.array(["cafeteria:gold.jpg#orig", "cafeteria:gold.jpg#flip",
                                        "cafeteria:other.jpg#orig", "web:gold.jpg#orig"]),
        f"real_{split}_x": features,
        f"real_{split}_y": labels,
    }

    known, known_labels, keys, excluded = real_split_without_gold(cache, split, {r"gold100\GOLD.jpg"})

    assert excluded == 2
    assert keys.tolist() == ["cafeteria:other.jpg#orig", "web:gold.jpg#orig"]
    np.testing.assert_array_equal(known, features[2:, :768])
    np.testing.assert_array_equal(known_labels, labels[2:])
