"""Starts Comet on Windows (run.py runs this in Comet's own environment, with its source on PYTHONPATH).

Comet has a Windows mode, but a library it loads for relaying video (off here) asks for `fcntl`, a module Windows does not
have. This gives it the one call it uses, flock on a lock file, with Windows' own file lock underneath. Comet's own code and
the libraries stay as they are. It runs again in Comet's helper process, which starts from this file too.
"""
import errno
import msvcrt
import sys
import types


def _flock(fd, how):
    if how & 8:                                     # LOCK_UN
        try:
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
        return
    try:
        msvcrt.locking(fd, msvcrt.LK_NBLCK if how & 4 else msvcrt.LK_LOCK, 1)
    except OSError as e:
        raise BlockingIOError(errno.EWOULDBLOCK, "locked by another") from e


def _with_fcntl(name):
    """Loads one module with the stand-in, and takes it away again: elsewhere its absence is what says "Windows"."""
    sys.modules["fcntl"] = types.SimpleNamespace(flock=_flock, LOCK_SH=1, LOCK_EX=2, LOCK_NB=4, LOCK_UN=8)
    try:
        __import__(name)
    finally:
        del sys.modules["fcntl"]


if sys.platform == "win32":
    _with_fcntl("mediaflow_proxy.utils.cache_utils")

if __name__ == "__main__":
    from comet.main import main
    main()
