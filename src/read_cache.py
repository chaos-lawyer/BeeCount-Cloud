"""Process-local LRU cache for expensive read-only projections.

Every cache key MUST include the relevant SyncChange high-water mark(s) (and
current UTC date if the response depends on "today"), so any write automatically
invalidates the entry with zero staleness.
"""

from __future__ import annotations

from collections import OrderedDict
import threading
from typing import Any, Callable, TypeVar

T = TypeVar("T")


class ReadResultCache:
    def __init__(self, maxsize: int = 512) -> None:
        self._maxsize = maxsize
        self._lock = threading.Lock()
        self._store: OrderedDict[Any, Any] = OrderedDict()

    def get(self, key: Any) -> Any | None:
        with self._lock:
            if key in self._store:
                self._store.move_to_end(key)
                return self._store[key]
        return None

    def set(self, key: Any, value: Any) -> None:
        with self._lock:
            self._store[key] = value
            self._store.move_to_end(key)
            while len(self._store) > self._maxsize:
                self._store.popitem(last=False)

    def get_or_compute(self, key: Any, compute: Callable[[], T]) -> T:
        hit = self.get(key)
        if hit is not None:
            return hit
        value = compute()
        self.set(key, value)
        return value

    def clear(self) -> None:
        with self._lock:
            self._store.clear()


read_result_cache = ReadResultCache(maxsize=512)
