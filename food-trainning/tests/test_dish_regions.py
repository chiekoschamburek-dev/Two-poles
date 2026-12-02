import io
import tarfile

import pytest
import torch

from foodkit.dish_regions import decode_regions, encode_targets, image_geometry, region_loss
from tools.train_dish_regions import Photo, localization_metrics, tar_range_images


@pytest.mark.parametrize("size", [(1280, 720), (600, 1000)])
def test_box_coordinates_round_trip_through_letterbox(size):
    geometry = image_geometry(size)
    width, height, left, top = geometry
    expected = torch.tensor([[0.20, 0.27, 0.64, 0.73]])
    transformed = expected * torch.tensor([width, height, width, height]) + torch.tensor([left, top, left, top])
    target = encode_targets(transformed)
    selected = target[:, 1].argmax()
    output = torch.full_like(target, -100.0)
    output[selected, :2] = 10.0
    output[selected, 2:] = torch.logit(target[selected, 2:])
    (actual, _), = decode_regions(output, geometry, 0.5)
    assert actual == pytest.approx(expected[0].tolist())
    assert region_loss(output.unsqueeze(0), target.unsqueeze(0)).isfinite()


def test_range_parser_skips_partial_first_and_last_members(tmp_path):
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w") as handle:
        for index in range(3):
            member = tarfile.TarInfo(f"images/{index}.jpg")
            payload = bytes([index]) * 768
            member.size = len(payload)
            handle.addfile(member, io.BytesIO(payload))
    path = tmp_path / "example.tar-range"
    path.write_bytes(archive.getvalue()[512:4096])
    assert list(tar_range_images(path)) == [("1.jpg", bytes([1]) * 768)]


def test_localization_score_counts_missed_boxes(tmp_path):
    photos = [Photo(tmp_path / "one.jpg", [[0.1, 0.1, 0.4, 0.4], [0.6, 0.6, 0.8, 0.8]], "test")]
    result = localization_metrics(photos, [[((0.1, 0.1, 0.4, 0.4), 0.9)]], 0.5)
    assert result["recall"] == result["ap50"] == 0.5
