from dataclasses import dataclass

from core.registry import register


@dataclass(frozen=True)
class ImageSpec:
    name: str
    docker_tag: str


register("image", "linux-desktop-v1")(ImageSpec("linux-desktop-v1", "scrutifai-desktop:v1"))
