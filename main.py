#!/usr/bin/env python3
"""
main.py - مُشغّل SHADOW BOT FACTORY لبيئات الاستضافة التي تعتمد على Python.

هذا الملف ليس التطبيق؛ التطبيق مكتوب بـ Node.js (index.js).
وظيفته فقط:
  1) التأكد من وجود Node.js و npm.
  2) تثبيت حزم npm الإنتاجية إذا لم يوجد node_modules.
  3) تشغيل `node index.js` كعملية فرعية مع تمرير المخرجات كما هي.
  4) تمرير إشارات الإيقاف (SIGTERM/SIGINT) للعملية الفرعية والخروج بنفس رمزها.

لا يحتوي أي منطق مخفي، ولا يكتب أي ملفات خارج مجلد المشروع.
"""
import os
import shutil
import signal
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.abspath(__file__))
NODE_MODULES = os.path.join(ROOT, "node_modules")


def log(message: str) -> None:
    print(f"[bootstrap] {message}", flush=True)


def fail(message: str, code: int = 1) -> "None":
    print(f"[bootstrap] خطأ: {message}", file=sys.stderr, flush=True)
    sys.exit(code)


def run_streamed(cmd, cwd=ROOT):
    """يشغّل أمراً ويطبع مخرجاته مباشرة. يعيد رمز الخروج."""
    log("تشغيل: " + " ".join(cmd))
    process = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, text=True, bufsize=1)
    assert process.stdout is not None
    for line in process.stdout:
        print(line, end="", flush=True)
    process.wait()
    return process.returncode


def ensure_node() -> None:
    if shutil.which("node") is None:
        fail("Node.js غير مثبت على الخادم. ثبّت Node.js 20 أو أحدث ثم أعد المحاولة.")
    try:
        version = subprocess.check_output(["node", "--version"], text=True).strip()
    except Exception as exc:  # noqa: BLE001
        fail(f"تعذر قراءة إصدار Node.js: {exc}")
    log(f"إصدار Node.js: {version}")
    major = 0
    try:
        major = int(version.lstrip("v").split(".")[0])
    except ValueError:
        pass
    if major and major < 20:
        fail(f"إصدار Node.js قديم ({version}). المطلوب 20 أو أحدث (المفضّل 22).")


def ensure_dependencies() -> None:
    if os.path.isdir(NODE_MODULES) and os.listdir(NODE_MODULES):
        log("الحزم مثبتة مسبقاً (node_modules موجود).")
        return
    if shutil.which("npm") is None:
        fail("npm غير متاح بجانب Node.js. ثبّت npm أو ارفع المشروع مع node_modules.")
    code = run_streamed(["npm", "install", "--omit=dev", "--no-audit", "--no-fund"])
    if code != 0:
        fail(f"فشل تثبيت الحزم (رمز {code}). راجع المخرجات أعلاه.")


def ensure_env_file() -> None:
    env_path = os.path.join(ROOT, ".env")
    example = os.path.join(ROOT, ".env.example")
    if not os.path.exists(env_path) and os.path.exists(example):
        shutil.copyfile(example, env_path)
        log("تم إنشاء .env من .env.example — عدّله بالقيم الحقيقية (BOT_TOKEN, ADMIN_ID, ENCRYPTION_KEY).")


def main() -> None:
    log("SHADOW BOT FACTORY - بدء التشغيل")
    ensure_node()
    ensure_env_file()
    ensure_dependencies()
    log("تشغيل التطبيق (node index.js)")

    child = subprocess.Popen(["node", "index.js"], cwd=ROOT)
    exit_code = {"value": 1}

    def forward(signum, _frame):
        log(f"استلام إشارة {signum} — إيقاف التطبيق")
        try:
            child.send_signal(signal.SIGTERM)
        except Exception:  # noqa: BLE001
            pass
        try:
            child.wait(timeout=15)
        except subprocess.TimeoutExpired:
            child.kill()
        sys.exit(0)

    signal.signal(signal.SIGTERM, forward)
    signal.signal(signal.SIGINT, forward)

    while True:
        try:
            exit_code["value"] = child.wait(timeout=5)
            break
        except subprocess.TimeoutExpired:
            continue

    log(f"انتهى التطبيق بالرمز {exit_code['value']}")
    sys.exit(exit_code["value"])


if __name__ == "__main__":
    main()
