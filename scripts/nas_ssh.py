#!/usr/bin/env python3
"""在绿联 NAS 上以 sudo 权限执行任意 shell 命令（paramiko SSH）。

用法:
    NAS_PASS=<密码> python scripts/nas_ssh.py "<命令>"
    NAS_PASS=<密码> python scripts/nas_ssh.py -f <本地文件> [远端目标路径]   # 上传文件（base64）

环境变量: NAS_HOST 默认 192.168.188.102, NAS_USER 默认 hebin, NAS_PASS 必填。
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


def run(cmd: str) -> int:
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        ssh.connect(HOST, 22, USER, PASSWORD, timeout=15)
        remote = "sudo -S bash -c " + shlex.quote(cmd)
        stdin, stdout, stderr = ssh.exec_command(remote)
        stdin.write(PASSWORD + "\n")
        stdin.flush()
        out = stdout.read().decode("utf-8", "replace")
        err = stderr.read().decode("utf-8", "replace")
        code = stdout.channel.recv_exit_status()
        if out:
            sys.stdout.write(out)
            if not out.endswith("\n"):
                sys.stdout.write("\n")
        err_lines = [l for l in err.splitlines() if l.strip() and "password for" not in l.lower()]
        if err_lines:
            print("[stderr]", "\n".join(err_lines), file=sys.stderr)
        return code
    finally:
        ssh.close()


def main() -> int:
    args = sys.argv[1:]
    if not args:
        sys.exit(__doc__)
    if args[0] == "-f":
        local = args[1]
        remote = args[2] if len(args) > 2 else "/tmp/" + os.path.basename(local)
        data = open(local, "rb").read()
        b64 = base64.b64encode(data).decode()
        tmp = remote + ".b64"
        # base64 内容较长时分块写入，避免命令行过长
        chunk = 60000
        run("rm -f %s" % shlex.quote(tmp))
        for i in range(0, len(b64), chunk):
            part = b64[i:i + chunk]
            rc = run("printf '%%s' %s >> %s" % (shlex.quote(part), shlex.quote(tmp)))
            if rc != 0:
                return rc
        return run("base64 -d %s > %s && rm -f %s && ls -la %s" % (shlex.quote(tmp), shlex.quote(remote), shlex.quote(tmp), shlex.quote(remote)))
    return run(" ".join(args))


if __name__ == "__main__":
    sys.exit(main())
