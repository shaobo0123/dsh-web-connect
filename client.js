window.__ModuleLoader__.load({
  id: 'dsh-web-connect',
  factory: (require) => {
    const { createElement: h, useState, useEffect, useRef } = require('react');
    let createPortal = null;
    try { createPortal = require('react-dom')?.createPortal ?? null; } catch {}

    const border = '1px solid var(--dsw-alias-border-l2)';
    const box = {
      border,
      borderRadius: 9,
      color: 'inherit',
      background: 'transparent',
      padding: '9px 12px',
      font: 'inherit',
      minWidth: 0,
    };
    const row = { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' };

    let lastRunning = false;
    const statusListeners = new Set();
    const emitRunning = (running) => {
      const next = Boolean(running);
      if (next === lastRunning) return;
      lastRunning = next;
      for (const fn of statusListeners) fn(next);
    };

    const isZh = () => !document.documentElement.lang || document.documentElement.lang.startsWith('zh');
    const txt = (a, b) => (isZh() ? a : b);

    function PhoneIcon({ size = 16 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('rect', { x: 6, y: 2.5, width: 12, height: 19, rx: 2.5 }),
        h('line', { x1: 10.5, y1: 18, x2: 13.5, y2: 18 }),
      );
    }

    function Panel({ compact = false, onClose }) {
      const [info, set] = useState(null);
      const [ip, choose] = useState('');
      const [port, number] = useState('14040');
      const [msg, note] = useState('');
      const [busy, wait] = useState(false);
      const pwd = useRef(null);
      const initialized = useRef(false);

      async function request(action, extra) {
        if (busy) return;
        const data = { action, ip, port: Number(port), ...extra };
        if (action === 'start') {
          data.password = pwd.current.value;
          if ((!info.hasPassword || data.password !== '') && data.password.trim().length < 6) {
            return note(txt('请设置至少 6 个字符的独立密码。', 'Use at least 6 characters.'));
          }
          pwd.current.value = '';
        }
        note('');
        wait(true);
        try {
          const r = await fetch('/_lan_simple_control', {
            method: action ? 'POST' : 'GET',
            credentials: 'same-origin',
            mode: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            headers: {
              'X-Lan-Panel': '1',
              ...(action ? { 'Content-Type': 'application/json', 'X-Lan-Panel-Key': info.panelKey } : {}),
            },
            body: action ? JSON.stringify(data) : undefined,
            signal: AbortSignal.timeout(12000),
          });
          if (!r.ok) {
            const detail = await r.json().catch(() => ({}));
            throw Error(`${action || 'status'} ${r.status} / ${detail.reason || 'DSH'}`);
          }
          const v = await r.json();
          set(v);
          emitRunning(Boolean(v.url));
          if (!initialized.current) {
            initialized.current = true;
            if (v.savedPort) number(String(v.savedPort));
            if (v.savedIp && v.list.some((a) => a.ip === v.savedIp)) choose(v.savedIp);
            else if (v.list[0]?.ip) choose(v.list[0].ip);
          } else if (!v.list.some((a) => a.ip === ip)) {
            choose(v.list[0]?.ip || '');
          }
          if (action === 'config' && extra?.autoStart && !v.hasPassword) {
            note(txt('已开启自动启动，请先设置密码并开启一次，下次启动 DSH 时会自动生效。', 'Auto-start saved. Set a password and start once first so it runs on next launch.'));
          }
          if (v.error) {
            note(
              {
                storage: txt('配置或密码保存失败。', 'Could not save settings or password.'),
                port: txt('端口已占用，请更换。', 'Port in use.'),
                input: txt('检查网卡、端口和密码。', 'Check your inputs.'),
                busy: txt('操作中，请刷新。', 'Refresh to check.'),
                EADDRNOTAVAIL: txt('网卡地址已改变，请刷新后重新选择。', 'Refresh and select the adapter again.'),
              }[v.error] || txt('启动失败，错误代码：', 'Start failed: ') + v.error,
            );
          }
        } catch (e) {
          set(null);
          note(txt('状态未知，访问可能仍在运行，请刷新确认。', 'Unknown status. Refresh. ') + e.message);
        } finally {
          wait(false);
        }
      }

      useEffect(() => {
        request();
      }, []);

      const button = (label, fn) =>
        h('button', { type: 'button', disabled: busy, onClick: fn, style: { ...box, cursor: 'pointer', fontWeight: 550 } }, label);

      return h(
        'section',
        { style: { display: 'grid', gap: compact ? 12 : 16, fontSize: 14, lineHeight: 1.6, maxWidth: compact ? '100%' : 620 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } },
          h('h2', { style: { margin: 0, fontSize: compact ? 17 : 20 } }, txt('远程连接', 'Remote Connect')),
          onClose &&
            h(
              'button',
              {
                type: 'button',
                onClick: onClose,
                'aria-label': txt('关闭', 'Close'),
                style: {
                  width: 28,
                  height: 28,
                  border: 'none',
                  borderRadius: 8,
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-secondary, inherit)',
                  cursor: 'pointer',
                  fontSize: 18,
                  lineHeight: 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                },
              },
              '×',
            ),
        ),
        h(
          'div',
          { style: { fontSize: 13, color: 'var(--dsw-alias-label-secondary, inherit)' } },
          txt(
            '仅在可信网络使用。登录后可完整操作此电脑上的 DSH。关闭、退出 DSH 或满 8 小时后断开。',
            'Trusted networks only. Login grants full DSH access. Stops on exit or after 8 hours.',
          ),
        ),
        info &&
          h(
            'div',
            { style: { display: 'grid', gap: 14, padding: compact ? 14 : 18, border, borderRadius: 14 } },
            info.url
              ? h(
                  'div',
                  { style: { display: 'grid', gap: 12 } },
                  h('strong', null, txt('已开启 · 手机连接同一 Wi-Fi，扫码或打开地址后核对证书，再输入访问密码', 'Ready · Scan on your phone')),
                  h('img', {
                    src: info.code,
                    alt: txt('局域网地址二维码', 'LAN QR code'),
                    width: 170,
                    height: 170,
                    style: { borderRadius: 8, background: '#fff' },
                  }),
                  h(
                    'div',
                    { style: row },
                    h('code', { style: { userSelect: 'all', overflowWrap: 'anywhere' } }, info.url + '/'),
                    button(txt('复制地址', 'Copy URL'), async () => {
                      try {
                        await navigator.clipboard.writeText(info.url + '/');
                        note(txt('已复制，不含密码。', 'Copied without password.'));
                      } catch {
                        note(txt('请手动复制地址。', 'Copy manually.'));
                      }
                    }),
                  ),
                  h(
                    'div',
                    { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, inherit)' } },
                    txt(
                      '自签名 HTTPS 证书。手机首次访问请核对 SHA-256 指纹，不一致时不要输入密码。',
                      'Self-signed certificate. Verify the SHA-256 fingerprint before entering the password.',
                    ),
                  ),
                  h('code', { style: { fontSize: 12, overflowWrap: 'anywhere', userSelect: 'all' } }, info.fingerprint),
                  button(txt('关闭并断开所有设备', 'Stop and disconnect'), () => request('stop')),
                )
              : h(
                  'form',
                  {
                    style: { display: 'grid', gap: 12 },
                    onSubmit: (e) => {
                      e.preventDefault();
                      request('start');
                    },
                  },
                  h('strong', null, txt('已关闭', 'Off')),
                  h(
                    'label',
                    { style: row },
                    txt('网卡', 'Adapter'),
                    h(
                      'select',
                      { style: { ...box, flex: 1 }, value: ip, onChange: (e) => choose(e.target.value) },
                      info.list.map((a) => h('option', { key: a.ip, value: a.ip }, a.name + ' · ' + a.ip)),
                    ),
                  ),
                  !info.list.length && txt('未找到可用的局域网 IPv4 地址。', 'No LAN IPv4 address.'),
                  h(
                    'label',
                    { style: row },
                    txt('端口', 'Port'),
                    h('input', {
                      style: { ...box, width: 105 },
                      type: 'number',
                      min: 1024,
                      max: 65535,
                      value: port,
                      required: true,
                      onChange: (e) => number(e.target.value),
                    }),
                  ),
                  h(
                    'label',
                    { style: { display: 'grid', gap: 6 } },
                    info.hasPassword
                      ? txt('密码已保存 · 留空沿用，输入新密码可更换', 'Saved · Leave blank to reuse or enter a new password')
                      : txt('设置访问密码 · 开启成功后自动保存', 'Set password · Saved after starting'),
                    h('input', {
                      type: 'password',
                      autoComplete: 'new-password',
                      ref: pwd,
                      required: !info.hasPassword,
                      minLength: 6,
                      maxLength: 128,
                      style: box,
                      placeholder: info.hasPassword ? txt('留空即可直接开启', 'Leave blank to reuse') : txt('至少 6 个字符', '6+ characters'),
                    }),
                  ),
                  h('button', { style: { ...box, fontWeight: 600, cursor: 'pointer' }, disabled: busy || !ip }, txt('开启远程连接', 'Start Remote Connect')),
                ),
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8, paddingTop: 10, borderTop: border, fontSize: 13, cursor: busy ? 'default' : 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: Boolean(info.autoStart),
                disabled: busy,
                onChange: (e) => request('config', { autoStart: e.target.checked }),
              }),
              h('span', null, txt('启动 DSH 时自动开启远程连接', 'Auto-start Remote Connect when DSH launches')),
            ),
          ),
        h('div', { style: row }, button(txt('刷新状态', 'Refresh'), () => request()), h('span', { role: 'status' }, busy ? txt('处理中…', 'Working…') : msg)),
      );
    }

    function QuickModal({ onClose }) {
      useEffect(() => {
        const onKey = (e) => {
          if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [onClose]);

      const modal = h(
        'div',
        {
          role: 'presentation',
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          },
        },
        h('div', {
          'aria-hidden': true,
          onClick: onClose,
          style: {
            position: 'absolute',
            inset: 0,
            background: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.28))',
            backdropFilter: 'var(--dsw-mask-blur, blur(2px))',
          },
        }),
        h(
          'div',
          {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': txt('远程连接', 'Remote Connect'),
            style: {
              position: 'relative',
              zIndex: 1,
              width: 'min(480px, calc(100vw - 32px))',
              maxHeight: 'calc(100vh - 48px)',
              overflowY: 'auto',
              padding: 20,
              borderRadius: 'var(--dsw-radius-xl, 16px)',
              background: 'var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base, #ffffff))',
              color: 'var(--dsw-alias-label-primary, inherit)',
              border,
              boxShadow: '0 16px 48px rgba(0, 0, 0, 0.22)',
              boxSizing: 'border-box',
            },
          },
          h(Panel, { compact: true, onClose }),
        ),
      );
      return createPortal && document.body ? createPortal(modal, document.body) : modal;
    }

    /**
     * Sidebar phone quick-connect button:
     *   - Expanded sidebar (wide=true): portals into the sibling `.triggerRow` directly
     *     to the right of `[data-slot="settings.launcher"]` (the user avatar row).
     *   - Collapsed rail (wide=false) or fallback: renders cleanly inside `sidebar.footer.action`.
     */
    function PhoneLauncher({ wide }) {
      const anchorRef = useRef(null);
      const [rowEl, setRowEl] = useState(null);
      const [open, setOpen] = useState(false);
      const [hover, setHover] = useState(false);
      const [running, setRunning] = useState(lastRunning);

      useEffect(() => {
        statusListeners.add(setRunning);
        let dead = false;
        let retryTimer;
        const poll = (retry) => {
          fetch('/_lan_simple_control', {
            method: 'GET',
            credentials: 'same-origin',
            mode: 'same-origin',
            cache: 'no-store',
            headers: { 'X-Lan-Panel': '1' },
            signal: AbortSignal.timeout(5000),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((v) => {
              if (dead || !v) return;
              emitRunning(Boolean(v.url));
              if (retry && !v.url && v.autoStart && v.hasPassword) {
                retryTimer = setTimeout(() => poll(false), 1500);
              }
            })
            .catch(() => {});
        };
        poll(true);
        return () => {
          dead = true;
          clearTimeout(retryTimer);
          statusListeners.delete(setRunning);
        };
      }, []);

      useEffect(() => {
        if (!wide || !createPortal) {
          setRowEl(null);
          return;
        }
        const findScopeAndRow = () => {
          let cur = anchorRef.current?.closest?.('[data-slot="sidebar.footer.action"]')?.parentElement;
          for (let i = 0; i < 4 && cur; i += 1) {
            const launcher = cur.querySelector?.('[data-slot="settings.launcher"]');
            if (launcher?.parentElement) return { scope: cur, row: launcher.parentElement };
            cur = cur.parentElement;
          }
          return {
            scope: anchorRef.current?.closest?.('[data-slot="sidebar.footer.action"]')?.parentElement?.parentElement || null,
            row: null,
          };
        };
        const sync = () => {
          const { row: found } = findScopeAndRow();
          setRowEl((prev) => (prev === found ? prev : found));
        };
        sync();
        const { scope } = findScopeAndRow();
        if (!scope || typeof MutationObserver === 'undefined') return;
        const obs = new MutationObserver(sync);
        obs.observe(scope, { childList: true, subtree: true });
        return () => obs.disconnect();
      }, [wide]);

      const label = running
        ? txt('远程连接（已开启，点击查看二维码）', 'Remote Connect (Active — click for QR code)')
        : txt('远程连接（点击用手机连接）', 'Remote Connect (Click to connect phone)');

      const buttonNode = h(
        'button',
        {
          type: 'button',
          'data-dsh-web-connect-trigger': '1',
          title: label,
          'aria-label': label,
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: () => setOpen((v) => !v),
          onMouseEnter: () => setHover(true),
          onMouseLeave: () => setHover(false),
          style: {
            position: 'relative',
            flex: 'none',
            width: wide && rowEl ? 32 : 36,
            height: wide && rowEl ? 32 : 36,
            marginRight: wide && rowEl ? 2 : 0,
            padding: 0,
            border: 'none',
            borderRadius: 'var(--dsw-radius-md, 8px)',
            background: hover || open ? 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12))' : 'transparent',
            color: running ? 'var(--dsw-alias-state-business-primary, #2563eb)' : 'var(--dsw-alias-label-secondary, inherit)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            transition: 'background-color 120ms ease, color 120ms ease',
          },
        },
        h(PhoneIcon, { size: wide && rowEl ? 17 : 18 }),
        running &&
          h('span', {
            'aria-hidden': true,
            style: {
              position: 'absolute',
              top: 5,
              right: 5,
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: '#22c55e',
              boxShadow: '0 0 0 2px var(--dsw-alias-bg-sidebar, var(--dsw-alias-bg-base, #fff))',
            },
          }),
      );

      const modalNode = open ? h(QuickModal, { onClose: () => setOpen(false) }) : null;
      if (wide && rowEl && createPortal) {
        return h('span', { ref: anchorRef, style: { display: 'none' } }, createPortal(buttonNode, rowEl), modalNode);
      }
      return h('div', { ref: anchorRef, style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } }, buttonNode, modalNode);
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        if (!('dshDesktop' in globalThis)) return;
        ctx.effect(() =>
          ctx.locale.register('webConnect', {
            zh: { title: '远程连接' },
            en: { title: 'Remote Connect' },
          }),
        );
        const t = ctx.locale.bind('webConnect');
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id: 'web-connect', order: 26, label: () => t('title') }, Panel),
        );
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register({ name: 'sidebar.footer.action', id: 'web-connect-phone', order: 50 }, PhoneLauncher),
        );
      },
    };
  },
});
