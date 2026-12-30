#!/usr/bin/env python3
"""An emulated ELM327 on a pseudo-terminal, for the OBD2 benchmark case.

The CLI under test opens the PTY slave as if it were a USB serial adapter, so
every byte goes through the same pyserial/termios path a real ELM327 uses.
Only the vehicle is simulated: the adapter handshake, command echoes, prompt
and PID replies follow the ELM327 line protocol.

    python3 fake-elm327.py /tmp/elm-requests.log

Prints the PTY slave path on stdout (one line) and appends every request and
reply to the log, which the benchmark checks to prove a full round trip.
"""
import os
import pty
import select
import sys
import time

LOG = sys.argv[1] if len(sys.argv) > 1 else '/tmp/elm327.log'

# Mode 01 (current data) and mode 03 (stored DTCs), fixed but plausible:
#   coolant 0x7B -> 83 C, STFT 0x7D -> -2.34 %, LTFT 0x82 -> +1.56 %,
#   RPM 0x1B00 -> 1728, speed 0x2A -> 42 km/h, O2 B1S1 0x5A -> 0.45 V,
#   one stored code 0x0133 -> P0133.
REPLIES = {
    '0100': '41 00 BE 3F A8 13',
    '0105': '41 05 7B',
    '0106': '41 06 7D',
    '0107': '41 07 82',
    '010C': '41 0C 1B 00',
    '010D': '41 0D 2A',
    '0114': '41 14 5A FF',
    '03': '43 01 33 00 00 00 00',
}


def log(line):
    with open(LOG, 'a', encoding='utf-8') as fh:
        fh.write(time.strftime('%H:%M:%S ') + line + '\n')


def reply_for(cmd):
    if cmd.startswith('AT'):
        if cmd in ('ATZ', 'ATI'):
            return 'ELM327 v1.5'
        return 'OK'
    return REPLIES.get(cmd, 'NO DATA')


def main():
    master, slave = pty.openpty()
    print(os.ttyname(slave), flush=True)
    buf = b''
    while True:
        ready, _, _ = select.select([master], [], [], 60)
        if not ready:
            continue
        try:
            chunk = os.read(master, 256)
        except OSError:
            break
        if not chunk:
            continue
        buf += chunk
        while b'\r' in buf:
            raw, buf = buf.split(b'\r', 1)
            cmd = raw.decode('ascii', 'replace').strip().replace(' ', '').upper()
            if not cmd:
                continue
            if cmd.startswith('ATD'):
                log(cmd + ' -> (adapter disconnected)')
                return
            resp = reply_for(cmd)
            log('%s -> %s' % (cmd, resp))
            os.write(master, (resp + '\r\r>').encode('ascii'))


if __name__ == '__main__':
    main()
