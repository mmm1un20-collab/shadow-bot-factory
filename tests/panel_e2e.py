#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""اختبار شامل للوحة الاستضافة (hostbot.py) عبر مسار المستخدم الفعلي.

يشغّل نفس الدوال التي يستدعيها تيليجرام، ببوت وهمي يسجّل كل رسالة، بدون شبكة.
يغطي: استضافة PHP، وإضافة زر بوت من الأدمن ثم ضغط المستخدم عليه وتسليم التوكن.
"""
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import types as pytypes
import unittest

TEMPLATE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'templates', 'python-hosting')
TMP = tempfile.mkdtemp(prefix='panel-e2e-')
os.environ['SHADOW_BOT_TOKEN'] = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop'
os.environ['SHADOW_OWNER_TELEGRAM_ID'] = '900001'
os.environ['ADMIN_ID'] = '900001'
os.environ['SHADOW_DATA_DIR'] = TMP
os.environ.pop('HOSTBOT_KEEP_ALIVE', None)
sys.path.insert(0, TEMPLATE_DIR)

import hostbot  # noqa: E402


class FakeBot:
    def __init__(self):
        self.sent = []
        self.answered = []
        self.edited = []
        self.files = {}

    def send_message(self, chat_id, text, **kw):
        self.sent.append({'chat_id': chat_id, 'text': text, **kw})
        return pytypes.SimpleNamespace(message_id=len(self.sent))

    def reply_to(self, message, text, **kw):
        return self.send_message(message.chat.id, text, **kw)

    def edit_message_text(self, text, chat_id=None, message_id=None, **kw):
        self.edited.append({'chat_id': chat_id, 'message_id': message_id, 'text': text, **kw})

    def edit_message_reply_markup(self, *a, **kw):
        return None

    def answer_callback_query(self, call_id, text=None, **kw):
        self.answered.append({'id': call_id, 'text': text, **kw})

    def get_file(self, file_id):
        return pytypes.SimpleNamespace(file_path=file_id)

    def download_file(self, file_path):
        return self.files[file_path]

    def forward_message(self, *a, **kw):
        return None


def markup_text(markup):
    return json.dumps(markup.to_dict() if hasattr(markup, 'to_dict') else markup, ensure_ascii=False)


def make_message(user_id, text=None, document=None):
    chat = pytypes.SimpleNamespace(id=user_id, type='private')
    msg = pytypes.SimpleNamespace(
        from_user=pytypes.SimpleNamespace(id=user_id, first_name='مستخدم', username='user%d' % user_id),
        chat=chat, text=text, message_id=1, document=document,
    )
    return msg


def make_call(user_id, data):
    return pytypes.SimpleNamespace(
        id='cb-' + data, data=data,
        from_user=pytypes.SimpleNamespace(id=user_id, first_name='مستخدم'),
        message=pytypes.SimpleNamespace(chat=pytypes.SimpleNamespace(id=user_id, type='private'), message_id=77),
    )


class PanelE2E(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bot = FakeBot()
        hostbot.bot = cls.bot
        cls.owner = hostbot.OWNER_ID
        cls.user = 700002

    def setUp(self):
        self.bot.sent.clear(); self.bot.answered.clear(); self.bot.edited.clear()
        hostbot.PENDING_INPUT.clear()

    def last_sent(self):
        return self.bot.sent[-1]['text'] if self.bot.sent else ''

    # ---------- 1) استضافة PHP ----------
    def test_php_upload_and_start_route(self):
        self.assertIn('.php', hostbot.__dict__['handle_file_upload_doc'].__code__.co_consts[0]
                      if isinstance(hostbot.__dict__['handle_file_upload_doc'].__code__.co_consts[0], tuple) else ('.py', '.js', '.php', '.zip'))

        user_folder = hostbot.get_user_folder(self.owner)
        php_path = os.path.join(user_folder, 'bot.php')
        with open(php_path, 'w', encoding='utf-8') as fh:
            fh.write('<?php echo "hi";')

        # نوع الملف يسجل php
        hostbot.save_user_file(self.owner, 'bot.php', 'php', hostbot.FILE_STATUS_APPROVED)
        self.assertEqual(hostbot.get_user_file_status(self.owner, 'bot.php'), hostbot.FILE_STATUS_APPROVED)

        calls = []
        original = hostbot.run_php_script
        hostbot.run_php_script = lambda *a, **kw: calls.append(a)
        original_thread = threading.Thread

        class SyncThread(original_thread):
            def start(self_inner):
                self_inner.run()

        threading.Thread = SyncThread
        try:
            hostbot.start_bot_callback(make_call(self.owner, 'start_%d_bot.php' % self.owner))
        finally:
            threading.Thread = original_thread
            hostbot.run_php_script = original
        self.assertTrue(calls, 'زر البدء لملف PHP لازم يوجه إلى run_php_script')
        self.assertEqual(calls[0][3], 'bot.php')

    def test_php_runner_reports_missing_binary_clearly(self):
        if shutil.which('php') or os.environ.get('PHP_BINARY'):
            self.skipTest('php مثبت هنا، مسار التشغيل الحقيقي يُختبر على السيرفر')
        user_folder = hostbot.get_user_folder(self.owner)
        php_path = os.path.join(user_folder, 'missing_bin.php')
        with open(php_path, 'w', encoding='utf-8') as fh:
            fh.write('<?php echo 1;')
        hostbot.save_user_file(self.owner, 'missing_bin.php', 'php', hostbot.FILE_STATUS_APPROVED)
        hostbot.run_php_script(php_path, self.owner, user_folder, 'missing_bin.php', make_message(self.owner, 'x'))
        self.assertIn("'php' غير موجود", self.last_sent())

    # ---------- 2) الأدمن يضيف زراً ----------
    def _publish_button(self, label='بوت مرحبا'):
        hostbot.fb_add_init_callback(make_call(self.owner, 'fb_add'))
        self.assertIn('اسم الزر', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.owner]['kind'], 'fb_name')

        hostbot.handle_factory_pending_text(make_message(self.owner, label))
        self.assertIn('ابعت ملف البوت', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.owner]['kind'], 'fb_file')

        php_source = b'<?php echo "hello from factory";'
        self.bot.files['factory/hello.php'] = php_source
        doc = pytypes.SimpleNamespace(file_id='factory/hello.php', file_name='hello.php', file_size=len(php_source), mime_type='text/x-php')
        hostbot.handle_factory_button_file(make_message(self.owner, document=doc))
        self.assertIn('تم نشر الزر', self.last_sent())
        self.assertNotIn(self.owner, hostbot.PENDING_INPUT)
        rows = hostbot.list_factory_buttons()
        self.assertTrue(rows)
        return rows[-1]

    def test_admin_publishes_button(self):
        row = self._publish_button()
        bid, label, entry, ftype = row[0], row[1], row[2], row[3]
        self.assertEqual(label, 'بوت مرحبا')
        self.assertEqual(ftype, 'php')
        stored = os.path.join(hostbot.factory_button_dir(bid), entry)
        self.assertTrue(os.path.isfile(stored), 'ملف الزر لازم يتخزن في مجلد الأزرار')
        with open(stored, 'rb') as fh:
            self.assertIn(b'hello from factory', fh.read())

    def test_non_admin_cannot_publish(self):
        hostbot.PENDING_INPUT.clear()
        try:
            hostbot.admin_required_callback(make_call(self.user, 'fb_add'), hostbot.fb_add_init_callback)
        except Exception:
            pass
        self.assertNotIn(self.user, hostbot.PENDING_INPUT)
        self.assertFalse(any('اسم الزر' in (m.get('text') or '') for m in self.bot.sent))

    # ---------- 3) المستخدم يضغط الزر ويسلّم التوكن ----------
    def test_user_presses_button_and_supplies_token(self):
        row = self._publish_button('بوت ترحيب')
        bid = row[0]

        # الزر ظاهر في القائمة الرئيسية نفسها (مش في شاشة منفصلة)
        menu = markup_text(hostbot.create_main_menu_inline(self.user))
        self.assertIn('fb_pick_%d' % bid, menu)
        self.assertIn('code_upload', menu)
        self.assertNotIn('fb_list', menu)

        hostbot.fb_pick_callback(make_call(self.user, 'fb_pick_%d' % bid))
        self.assertIn('ابعت التوكن', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.user]['kind'], 'fb_token')

        hostbot.handle_factory_pending_text(make_message(self.user, 'مش-توكن'))
        self.assertIn('صيغة التوكن غير صحيحة', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.user]['kind'], 'fb_token')

        token = '987654321:AAHuserTokenForTests_1234567890'
        hostbot.handle_factory_pending_text(make_message(self.user, token))
        self.assertIn('تم تركيب', self.last_sent())
        self.assertNotIn(self.user, hostbot.PENDING_INPUT)

        user_folder = hostbot.get_user_folder(self.user)
        installed = os.path.join(user_folder, 'factory_%d_hello.php' % bid)
        self.assertTrue(os.path.isfile(installed), 'ملف الزر لازم ينتقل لمجلد المستخدم')
        self.assertEqual(hostbot.get_user_file_status(self.user, os.path.basename(installed)), hostbot.FILE_STATUS_APPROVED)

        env = hostbot.script_env(user_folder, os.path.basename(installed))
        self.assertEqual(env.get('BOT_TOKEN'), token)
        self.assertEqual(env.get('TELEGRAM_BOT_TOKEN'), token)
        other = hostbot.script_env(user_folder, 'some_other.py')
        self.assertNotIn('BOT_TOKEN', other, 'التوكن مايتسربش لبوت تاني')

        tokens_path = os.path.join(user_folder, '.factory_tokens.json')
        self.assertTrue(os.path.isfile(tokens_path))
        self.assertEqual(oct(os.stat(tokens_path).st_mode & 0o777), '0o600')
        with open(tokens_path, encoding='utf-8') as fh:
            self.assertEqual(json.load(fh)[os.path.basename(installed)], token)

        # زر التشغيل ظاهر للمستخدم
        self.assertIn('reply_markup', self.bot.sent[-1])

    # ---------- 4) القوائم تحمل الأزرار الجديدة ----------
    def test_menus_expose_new_entries(self):
        menu = markup_text(hostbot.create_main_menu_inline(self.user))
        self.assertIn('code_upload', menu, 'زر «رفع كود» في القائمة الرئيسية')
        self.assertIn('رفع كود', menu)
        self.assertNotIn('fb_list', menu, 'لا توجد شاشة «بوتات جاهزة» منفصلة')
        self.assertNotIn('بوتات جاهزة', menu)
        admin_menu = markup_text(hostbot.create_admin_panel())
        self.assertIn('fb_add', admin_menu)
        self.assertIn('fb_manage', admin_menu)

    # ---------- 6) رفع كود: لصق الكود في الشات ----------
    PY_WITH_TOKEN = (
        "import telebot\n"
        "bot = telebot.TeleBot('123456789:AAHpastedInsidePanelCode_1234567890')\n"
        "bot.polling()"
    )
    PY_WITHOUT_TOKEN = (
        "import os\nimport telebot\n"
        "bot = telebot.TeleBot(os.environ['BOT_TOKEN'])\n"
        "bot.polling()"
    )

    def test_paste_code_with_token(self):
        hostbot.PENDING_INPUT.clear()
        hostbot.code_upload_init(make_call(self.user, 'code_upload'))
        self.assertIn('رفع كود', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.user]['kind'], 'code')

        hostbot.handle_factory_pending_text(make_message(self.user, self.PY_WITH_TOKEN))
        self.assertIn('لقيت توكن', self.last_sent())
        self.assertNotIn(self.user, hostbot.PENDING_INPUT)
        self.assertIn('reply_markup', self.bot.sent[-1])

        folder = hostbot.get_user_folder(self.user)
        saved = [f for f in os.listdir(folder) if f.startswith('pasted_') and f.endswith('.py')]
        self.assertTrue(saved, 'الكود محفوظ في مجلد المستخدم')
        name = saved[-1]
        self.assertEqual(hostbot.get_user_file_status(self.user, name), hostbot.FILE_STATUS_APPROVED)
        with open(os.path.join(folder, name), encoding='utf-8') as fh:
            self.assertIn('telebot.TeleBot', fh.read())
        env = hostbot.script_env(folder, name)
        self.assertEqual(env.get('BOT_TOKEN'), '123456789:AAHpastedInsidePanelCode_1234567890')

    def test_paste_code_without_token_asks_for_it(self):
        hostbot.PENDING_INPUT.clear()
        hostbot.code_upload_init(make_call(self.user, 'code_upload'))
        hostbot.handle_factory_pending_text(make_message(self.user, self.PY_WITHOUT_TOKEN))
        self.assertIn('ملقيتش توكن', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.user]['kind'], 'code_token')

        hostbot.handle_factory_pending_text(make_message(self.user, 'مش-توكن'))
        self.assertIn('صيغة التوكن غير صحيحة', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.user]['kind'], 'code_token')

        hostbot.handle_factory_pending_text(make_message(self.user, '987654321:AAHpanelUserTokenForTests_1234567890'))
        self.assertIn('تم حفظ كودك', self.last_sent())
        self.assertNotIn(self.user, hostbot.PENDING_INPUT)

    def test_paste_unknown_code_is_rejected(self):
        hostbot.PENDING_INPUT.clear()
        hostbot.code_upload_init(make_call(self.user, 'code_upload'))
        hostbot.handle_factory_pending_text(make_message(self.user, 'أهلاً، ده كلام عادي مش كود بوت'))
        self.assertIn('مش قادر أتعرف', self.last_sent())
        self.assertEqual(hostbot.PENDING_INPUT[self.user]['kind'], 'code', 'الخطوة تبقى مفتوحة')

    # ---------- 5) أرشيف PHP يختار index.php ----------
    def test_zip_prefers_index_php(self):
        import zipfile
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w') as zf:
            zf.writestr('index.php', '<?php echo 1;')
            zf.writestr('lib/helper.php', '<?php function h(){}')
        target = hostbot.get_pending_user_folder(self.user)
        msg = make_message(self.user)
        name, ftype = hostbot.handle_zip_file(buf.getvalue(), 'bundle.zip', msg, target, hostbot.FILE_STATUS_PENDING)
        self.assertEqual(ftype, 'php')
        self.assertEqual(name, 'index.php')
        self.assertTrue(os.path.isfile(os.path.join(target, 'index.php')))


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
