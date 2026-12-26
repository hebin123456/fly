#!/usr/bin/env python3
"""从 NAS 下载文件（通过 sudo cat + base64，只读）。

用法: NAS_PASS=<密码> python scripts/nas_get.py <远端绝对路径> <本地路径>
"""
import base64
import os
import shlex
import sys

import paramiko

HOST = os.environ.get("NAS_HOST", "192.168.188.102")
USER = os.environ.get("NAS_USER", "hebin")
PASSWORD = os.environ.get("NAS_PASS", "")
if not PASSWORD:
    sys.exit("错误：请先设置环境变量 NAS_PASS")


def main() -> int:
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    remote, local = sys.argv[1], sys.argv[2]
    cmd = "sudo -S bash -c " + shlex.quote("base64 -w0 " + shlex.quote(remote))
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(HOST, 22, USER, PASSWORD, timeout=15)
    try:
        stdin, stdout, stderr = ssh.exec_command(cmd)
        stdin.write(PASSWORD + "\n")
        stdin.flush()
        out = stdout.read()
        err = stderr.read().decode("utf-8", "replace")
        code = stdout.channel.recv_exit_status()
        if code != 0:
            sys.stderr.write(err)
            return code
        data = base64.b64decode(out.strip())
        os.makedirs(os.path.dirname(os.path.abspath(local)), exist_ok=True)
        with open(local, "wb") as f:
            f.write(data)
        print(f"downloaded {remote} -> {local} ({len(data)} bytes)")
    finally:
        ssh.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
