"""Optional browser acceptance test. Run from engine/ with Playwright Python."""
from playwright.sync_api import sync_playwright
import tempfile, os, subprocess, shutil, signal
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    env = dict(os.environ, LOCUS_NPC='off', LOCUS_HOME=tmp + '/live', LOCUS_PORT='0')
    env.pop('LOCUS_CLIENT', None)
    env.pop('LOCUS_CONNECTION', None)

    def start():
        p = subprocess.Popen(['node', '--disable-warning=ExperimentalWarning', 'src/alpha/start.ts'], env=env, stdout=subprocess.PIPE, text=True)
        lines = [p.stdout.readline().strip() for i in range(4)]
        assert lines[2].startswith('玩家 '), lines[:2]
        return (p, lines[2].split()[1], lines[3].split()[1])

    def cli(*args):
        return subprocess.check_output(['node', 'src/alpha/client.ts', *args], env=env, text=True).strip()

    def stop(p):
        p.send_signal(signal.SIGTERM)
        p.wait(timeout=6)
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium'), headless=True)
    page = browser.new_page(viewport={'width': 1180, 'height': 820})
    page.set_default_timeout(10000)
    page.on('pageerror', lambda e: print('page error', e))

    def act(text, expect):
        page.fill('#line', text)
        page.press('#line', 'Enter')
        page.wait_for_function("s=>document.querySelector('#history div:last-child p')?.textContent.includes(s)", arg=expect)
    p, url, observer = start()
    try:
        page.goto(url)
        page.wait_for_selector('#world option', state='attached')
        page.click('#create button.primary')
        page.wait_for_selector('#play')
        print('start', page.inner_text('#scene'))
        assert '短工' not in page.inner_text('#choices')
        page.locator('#choices button').filter(has_text='交谈').click()
        page.locator('#choices button').filter(has_text='打听短工').click()
        page.wait_for_selector('#history div')
        assert '短工' in page.inner_text('#history')
        act('你好', '你好啊')
        page.locator('#choices button').filter(has_text='结束交谈').click()
        page.wait_for_selector('#mode', state='hidden')
        act('购买 布 1 5', '铃声')

        def lose(route):
            response = route.fetch()
            assert response.ok
            route.abort()
        page.route('**/alpha/2', lose, times=1)
        page.fill('#line', '购买 布 1 5')
        page.press('#line', 'Enter')
        page.wait_for_selector('#retry')
        page.reload()
        page.wait_for_selector('text=你付了钱，把货接到手里。')
        assert page.locator('#history div').count() == 4
        page.fill('#note', '甲局笔记')
        page.click('#save')
        page.wait_for_selector('text=手记已保存。')
        page.evaluate('window.scrollTo(0,0)')
        if os.getenv('ALPHA_SCREENSHOT'):
            page.screenshot(path=os.environ['ALPHA_SCREENSHOT'])
        print('browser', page.inner_text('#self'))
        print('cli', cli('new', 'v2', '阿禾'), cli('1'), cli('2'), cli('2'), cli('说', '你好'), cli('说', '河埠还有船吗？'))
        assert '河埠' in cli('history') and '甲局' not in cli('note')
        assert '甲局' not in cli('list')
        assert page.locator('#runs button').count() == 1
        ob = browser.new_page()
        ob.goto(observer)
        ob.wait_for_selector('#runs button')
        assert ob.locator('#runs button').count() == 2
        ob.locator('#runs button').first.click()
        ob.wait_for_selector('#inspect')
        assert '甲局笔记' not in ob.inner_text('#inspect')
        stop(p)
        import json
        for run in os.listdir(os.path.join(env["LOCUS_HOME"], "runs")):
            tianli = ["node", "src/alpha/tianli.ts", run]
            stub_out = subprocess.check_output(tianli + ["draft-stub"], env=env, text=True)
            assert "甲局笔记" not in stub_out and json.loads(stub_out) is not None
            dec = os.path.join(tmp, f"decision-{run}.json")
            with open(dec, "w") as f:
                f.write(stub_out)
            assert "已写回" in subprocess.check_output(tianli + ["apply", dec], env=env, text=True)
            assert "重复提交" in subprocess.check_output(tianli + ["apply", dec], env=env, text=True)
            review = ["node", "src/alpha/review.ts", run]
            assert not json.loads(subprocess.check_output(review, env=env))["rows"]
        shutil.copytree(env['LOCUS_HOME'], tmp + '/backup')
        p, url, observer = start()
        assert '河埠' in cli('history')
        assert '大叔又想了想' in cli('观察')
        cli('观察')
        assert cli('history').count('大叔又想了想') == 1
        page.goto(url)
        page.reload()
        page.wait_for_selector('#runs button')
        page.locator('#runs button').first.click()
        page.wait_for_selector('#play')
        assert '7 文' in page.inner_text('#self') and page.input_value('#note') == '甲局笔记'
        assert '大叔又想了想' not in page.inner_text('#history')
        act('交谈 大叔 工作', '没有再说')
        stop(p)
        env['LOCUS_HOME'] = tmp + '/restored'
        shutil.copytree(tmp + '/backup', env['LOCUS_HOME'])
        p, url, observer = start()
        assert '河埠' in cli('history')
        print('RESTART AND RESTORE PASS')
        page.goto(url)
        page.wait_for_selector('#world option[value=v3]', state='attached')
        page.select_option('#world', 'v3')
        page.select_option('#profile', '阿青')
        page.click('#create button.primary')
        page.wait_for_selector('#play')
        act('查看 代送的小包', '周记染坊')
        act('前往 街左集场', '铃声')
        act('前往 街左集场', '掌柜')
        act('交付 代送的小包 1', '付了你 2 文')
        act('交付 代送的小包 2', '付了你 4 文')
        assert '18 文' in page.inner_text('#self')
        print('V3 PARTIAL DELIVERY PASS')
        stop(p)
        env.update(LOCUS_HOME=tmp+'/fold', LOCUS_BUILD='demo')
        p, url, observer = start()
        page = browser.new_page()
        page.set_default_timeout(6000)
        page.goto(url)
        page.wait_for_selector('#world option[value="zhedu-v1"]', state='attached')
        assert page.input_value('#world') == 'zhedu-v1'
        page.click('#create button.primary')
        def choose(label):
            button = page.locator('#choices button').filter(has_text=label).first
            old = button.element_handle()
            button.click()
            page.wait_for_function("(e) => !e.isConnected", arg=old)
            if '进度已变化' in page.inner_text('#feedback'):
                button.click()
                page.wait_for_function("() => !document.querySelector('#feedback').innerText.includes('进度已变化')")
            if label == '下次若':
                page.wait_for_function("() => document.querySelector('#scene').innerText.includes('记数板')")
                page.wait_for_timeout(600)
        for label in ['歇脚院','下一页','前往石作棚','与石匠','选石料','断石','能再指','结束交谈','棚外料桌','与年轻女子','试开之前']:
            choose(label)
        assert '我能作证' in page.inner_text('#history')
        for label in ['结束交谈','前往石作棚','与石匠','下次若','结束交谈','前往旧磨房','与磨工','称呼','怎么卖','商量购买','买磨纹','结束交谈','查看磨纹','前往石作棚','与石匠','交付磨纹','交到后']:
            for _ in range(12):
                if page.locator('#choices button').filter(has_text=label).count():
                    break
                if '下一页' not in page.inner_text('#choices'):
                    break
                choose('下一页')
            print("ZHEDU",label)
            choose(label)
        page.locator('#history').get_by_text('先留着和旧的比对', exact=False).first.wait_for()
        assert '9 文' in page.inner_text('#self')
        ob = browser.new_page()
        ob.goto(observer)
        ob.locator('#runs button').first.click()
        ob.locator('#trace').get_by_text('地点 旧磨房', exact=False).first.wait_for(timeout=5000)
        assert '已发布' in ob.inner_text('#trace') and '离线样本' in ob.inner_text('#scene')
        assert not page.is_visible('#monitor')
        ob.click('#refresh')
        assert '旧磨房' in ob.inner_text('#trace')
        print('ZHEDU AUTO BUILD PASS')
    finally:
        if p.poll() is None:
            stop(p)
        browser.close()
