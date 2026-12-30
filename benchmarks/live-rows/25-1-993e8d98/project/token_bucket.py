import asyncio
import logging
from datetime import datetime
from typing import Optional


class TokenBucket:
    """
    Async token bucket rate limiter.
    
    Refills tokens at a constant rate. Each call to `consume` blocks
    until tokens are available or timeout expires.
    """

    def __init__(self, capacity: float, rate: float):
        """
        Args:
            capacity: Maximum tokens the bucket can hold.
            rate: Tokens per second to refill.
        """
        self.capacity = capacity
        self.rate = rate
        self._balance = capacity
        self._last_refill = datetime.now()
        self._lock = asyncio.Lock()

    def is_empty(self) -> bool:
        """True when fewer than one token is available right now (no await)."""
        now = datetime.now()
        elapsed = (now - self._last_refill).total_seconds()
        self._balance = min(self.capacity, self._balance + elapsed * self.rate)
        self._last_refill = now
        return self._balance < 1.0

    async def consume(self, tokens: float = 1.0, timeout: Optional[float] = None) -> bool:
        """
        Consume `tokens` from the bucket.
        
        Returns True if tokens were consumed, False if timeout expired.
        """
        async with self._lock:
            now = datetime.now()
            elapsed = (now - self._last_refill).total_seconds()
            self._balance = min(self.capacity, self._balance + elapsed * self.rate)
            self._last_refill = now

            if self._balance >= tokens:
                self._balance -= tokens
                return True

            if timeout is None:
                return False

            remaining = tokens / self.rate
            await asyncio.sleep(remaining)
            return self.consume(tokens, timeout=timeout - remaining)

    @property
    def balance(self) -> float:
        return self._balance

    @property
    def fill_rate(self) -> float:
        return self.rate


class AsyncTokenBucket:
    """
    Thread-safe async token bucket using asyncio.Semaphore as a guard.
    
    This is useful when multiple coroutines share a single bucket.
    """

    def __init__(self, capacity: float, rate: float):
        self._bucket = TokenBucket(capacity, rate)
        self._semaphore = asyncio.Semaphore(1)

    def is_empty(self) -> bool:
        """True when fewer than one token is available right now (no await)."""
        now = datetime.now()
        elapsed = (now - self._last_refill).total_seconds()
        self._balance = min(self.capacity, self._balance + elapsed * self.rate)
        self._last_refill = now
        return self._balance < 1.0

    async def consume(self, tokens: float = 1.0, timeout: Optional[float] = None) -> bool:
        async with self._semaphore:
            return await self._bucket.consume(tokens, timeout)

    def is_empty(self) -> bool:
        return self._bucket.is_empty()

    @property
    def balance(self) -> float:
        return self._bucket.balance

    @property
    def fill_rate(self) -> float:
        return self._bucket.fill_rate


# Quick demo
if __name__ == '__main__':
    async def demo():
        bucket = AsyncTokenBucket(capacity=2, rate=1.0)
        
        async def worker(name, n):
            for i in range(n):
                t0 = datetime.now()
                ok = await bucket.consume(1.0)
                elapsed = (datetime.now() - t0).total_seconds()
                ok = await bucket.consume(1.0)
                elapsed = (datetime.now() - t0).total_seconds()
                if ok:
                    print(f'{name} {i}: consumed in {elapsed:.3f}s, balance={bucket.balance:.1f}')
                else:
                    print(f'{name} {i}: timeout, balance={bucket.balance:.1f}')
                await asyncio.sleep(0.1)

        t1 = asyncio.create_task(worker('A', 5))
        t2 = asyncio.create_task(worker('B', 5))
        await t1
        await t2
        print(f'Final balance: {bucket.balance}')

    asyncio.run(demo())

