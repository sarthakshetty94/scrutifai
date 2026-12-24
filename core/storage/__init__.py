from core.settings import settings
from core.storage.base import Storage, input_key, live_copy_key, live_copy_prefix, output_key, preview_key, user_blob_key, video_key


def get_storage() -> Storage:
    if settings.storage_backend == "local":
        from core.storage.local import LocalStorage

        return LocalStorage(settings.storage_dir)
    if settings.storage_backend == "s3":
        from core.storage.s3 import S3Storage

        return S3Storage(
            endpoint=settings.s3_endpoint,
            bucket=settings.s3_bucket,
            access_key=settings.s3_access_key,
            secret_key=settings.s3_secret_key,
            region=settings.s3_region,
        )
    raise ValueError(f"unknown storage backend: {settings.storage_backend!r}")


__all__ = ["Storage", "get_storage", "input_key", "live_copy_key", "live_copy_prefix", "output_key", "user_blob_key", "video_key"]
