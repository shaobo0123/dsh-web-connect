window.__ModuleLoader__.load({
  id: 'dsh-web-connect',
  factory: (require) => {
    const { createElement: h, useEffect, useState, useRef } = require('react');
    let createPortal = null;
    try { createPortal = require('react-dom')?.createPortal ?? null; } catch {}

    let Primitives = null;
    try { Primitives = require('@deepseek-ai/dsh-client-ui-primitives/client'); } catch {}
    const Button = Primitives?.Button ?? null;

    const CONTROL = '/_web_connect_control';
    const card = {
      display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0, padding: 16, boxSizing: 'border-box',
      border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2))',
      borderRadius: 'var(--dsw-radius-xl, 16px)',
      background: 'var(--dsw-alias-settings-card-fill, transparent)',
      color: 'var(--dsw-alias-label-primary, inherit)',
    };
    const flushCard = { ...card, border: 'none', borderRadius: 0, background: 'transparent', padding: 0 };
    const heading = { margin: 0, fontSize: 14, lineHeight: '22px', fontWeight: 500 };
    const hint = { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary, inherit)' };
    const row = { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'wrap' };
    const field = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, minWidth: 0, flexWrap: 'wrap' };
    const input = {
      width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '6px 10px', font: 'inherit',
      fontSize: 13, lineHeight: '20px', color: 'inherit', WebkitTextFillColor: 'currentColor',
      background: 'transparent', border: '0.5px solid var(--dsw-alias-border-l2)',
      borderRadius: 'var(--dsw-radius-sm, 8px)',
    };
    const mono = { fontFamily: 'var(--ds-font-family-code, ui-monospace, monospace)', fontSize: 13, lineHeight: '20px', overflowWrap: 'anywhere' };

    const isZh = () => !document.documentElement.lang || document.documentElement.lang.startsWith('zh');
    const txt = (zh, en) => (isZh() ? zh : en);

    let status = null;
    let revision = 0;
    let pluginApi = null;
    let officialRow = null;
    const listeners = new Set();
    const publish = () => { for (const run of listeners) run(); };

    const OFFICIAL_MODULE = '@deepseek-ai/dsh-client-remote-connection';

    let pairing = { requests: [], pollIntervalMs: 2000 };
    let pairingTimer = null;

    const pairingIds = () => pairing.requests.map(item => item.id).join(',');

    /** Read pending pairing requests once; the official Host owns the codes and the decisions. */
    async function readPairing() {
      const service = globalThis.__webConnectRemote;
      if (!service?.pairingRequests) {
        pairing = { requests: [], pollIntervalMs: 2000 };
        return pairing;
      }
      const before = pairingIds();
      try {
        const result = await service.pairingRequests(AbortSignal.timeout(5000));
        if (result?.ok) {
          pairing = {
            requests: result.value?.requests ?? [],
            pollIntervalMs: Math.max(1000, result.value?.pollIntervalMs || 2000),
          };
        }
      } catch {}
      if (pairingIds() !== before) publish();
      return pairing;
    }

    function pollPairing() {
      if (pairingTimer) return;
      const tick = async () => {
        await readPairing();
        pairingTimer = setTimeout(tick, pairing.pollIntervalMs);
      };
      tick();
    }

    function stopPairing() {
      clearTimeout(pairingTimer);
      pairingTimer = null;
    }

    async function decidePairing(id, decision) {
      const service = globalThis.__webConnectRemote;
      if (!service?.decidePairing) return 'unavailable';
      try {
        const result = await service.decidePairing(id, decision, AbortSignal.timeout(8000));
        if (result?.ok) {
          pairing = { ...pairing, requests: pairing.requests.filter(item => item.id !== id) };
          publish();
          return result.value;
        }
      } catch {}
      await readPairing();
      return 'unavailable';
    }

    /** Read whether the official remote-connection row is enabled in this profile. */
    async function refreshOfficial() {
      if (!pluginApi?.listPlugins) { officialRow = null; publish(); return null; }
      try {
        const result = await pluginApi.listPlugins();
        if (!result?.ok) throw Error('unavailable');
        const row = (result.value || []).find(entry => entry.moduleName === OFFICIAL_MODULE);
        officialRow = row ? { entryId: row.entryId, enabled: row.enabled !== false } : null;
      } catch {
        officialRow = null;
      }
      publish();
      return officialRow;
    }

    function useStatus() {
      const [, bump] = useState(0);
      useEffect(() => {
        const run = () => bump(n => n + 1);
        listeners.add(run);
        run();
        return () => { listeners.delete(run); };
      }, []);
      return status;
    }

    async function loadStatus() {
      const id = ++revision;
      try {
        const reply = await fetch(CONTROL, {
          headers: { 'X-Web-Connect-Panel': '1' },
          credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          signal: AbortSignal.timeout(6000),
        });
        if (!reply.ok) throw Error(String(reply.status));
        const value = await reply.json();
        if (id === revision) status = value;
      } catch {
        if (id === revision) status = null;
      }
      publish();
      return status;
    }

    async function post(action, extra) {
      const reply = await fetch(CONTROL, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: {
          'X-Web-Connect-Panel': '1',
          'Content-Type': 'application/json',
          'X-Web-Connect-Key': status?.panelKey ?? '',
        },
        body: JSON.stringify({ action, ...extra }),
        signal: AbortSignal.timeout(12000),
      });
      if (!reply.ok) throw Error(String(reply.status));
      const value = await reply.json();
      revision++;
      status = value;
      publish();
      return value;
    }

    function ActionButton({ variant = 'outline', disabled, onClick, children }) {
      if (Button) return h(Button, { size: 'sm', variant, disabled, onClick }, children);
      return h('button', {
        type: 'button', disabled, onClick,
        style: {
          flex: 'none', padding: '5px 12px', font: 'inherit', fontSize: 13, lineHeight: '20px',
          fontWeight: 500, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1,
          borderRadius: 'var(--dsw-radius-sm, 8px)', color: 'inherit', boxSizing: 'border-box',
          border: '0.5px solid var(--dsw-alias-border-l2)',
          background: variant === 'primary' ? 'var(--dsw-alias-state-business-primary, #2563eb)' : 'transparent',
        },
      }, children);
    }

    function Switch({ label, checked, disabled, onToggle }) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-label': label, 'aria-checked': Boolean(checked),
        disabled, onClick: onToggle,
        style: {
          flex: 'none', width: 38, height: 22, padding: 2, border: 0, borderRadius: 12,
          cursor: disabled ? 'wait' : 'pointer',
          background: checked ? 'var(--dsw-alias-state-business-primary, #2563eb)' : 'var(--dsw-alias-border-l2, #999)',
          opacity: disabled ? 0.6 : 1,
        },
      }, h('span', {
        style: {
          display: 'block', width: 18, height: 18, borderRadius: '50%', background: '#fff',
          transform: `translateX(${checked ? 16 : 0}px)`, transition: 'transform 150ms ease',
        },
      }));
    }

    const errors = {
      port: txt('端口已被占用，请换一个。', 'Port is already in use.'),
      stale: txt('转发状态已变化，请重新修改。', 'Forwarding changed. Edit the port again.'),
      input: txt('端口需为 1024 到 65535。', 'Use a port from 1024 to 65535.'),
      busy: txt('操作进行中，请稍候。', 'Busy, try again.'),
      storage: txt('无法保存设置。', 'Could not save settings.'),
      invalidKey: txt('密钥格式不正确。', 'Invalid key format.'),
      action: txt('未知操作。', 'Unknown action.'),
      plugin: txt('无法切换官方插件，请在插件页操作。', 'Could not toggle the official plugin. Use the Plugins page.'),
    };

    function parsePrefix(text) {
      const address = text.trim();
      if (!/^https?:\/\//i.test(address) || /[\\?#\s]/.test(address)) throw Error('prefix');
      const url = new URL(address);
      if (url.username || url.password || !url.hostname) throw Error('prefix');
      if (!url.pathname.endsWith('/')) url.pathname += '/';
      return url;
    }

    function forwardLink(base, key) {
      if (!key) throw Error('unavailable');
      base.searchParams.set('key', key);
      return base.href;
    }

    function KeySettings({ state, busy, send }) {
      const [draft, setDraft] = useState('');
      const [pending, setPending] = useState(null);
      const valid = /^[A-Za-z0-9_-]{6,128}$/.test(draft);
      const rules = txt('使用 6–128 位英文字母、数字、连字符或下划线。建议使用长随机密钥。', 'Use 6–128 letters (A–Z, a–z), digits, hyphens or underscores. A long random key is recommended.');
      useEffect(() => { setDraft(''); setPending(null); }, [state.key]);
      return h('div', { style: { display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2)' } },
        h('h4', { style: heading }, txt('固定密钥', 'Fixed key')),
        h('label', { style: { ...hint, display: 'grid', gap: 6 } }, txt('自定义密钥', 'Custom key'),
          h('input', { type: 'password', autoComplete: 'new-password', spellCheck: false, style: input,
            value: draft, disabled: busy || pending !== null, placeholder: txt('输入新密钥', 'Enter a new key'),
            'aria-invalid': !!draft && !valid, onChange: e => setDraft(e.target.value) })),
        h('p', { style: hint, role: 'status' }, draft && draft === state.key ? txt('与当前密钥相同。', 'Already in use.')
          : draft && !valid ? txt('格式不正确：', 'Invalid format: ') + rules : rules),
        pending === null ? h('div', { style: row },
          h(ActionButton, { variant: 'primary', disabled: busy || !valid || draft === state.key, onClick: () => setPending('custom') }, txt('保存自定义密钥', 'Save custom key')),
          h(ActionButton, { disabled: busy, onClick: () => setPending('random') }, txt('随机生成', 'Generate random key')))
        : h('div', { style: row },
          h('p', { style: hint, role: 'alert' }, txt('更换后旧链接和二维码将失效，所有密钥设备将断开。', 'Old links and QR codes will stop working and all key devices will disconnect.')),
          h(ActionButton, { disabled: busy, onClick: () => {
            send(pending === 'custom' ? 'setKey' : 'key', pending === 'custom' ? { value: draft } : {});
            setPending(null);
          } }, pending === 'custom' ? txt('确认保存', 'Confirm save') : txt('确认随机生成', 'Confirm generation')),
          h(ActionButton, { disabled: busy, onClick: () => setPending(null) }, txt('取消', 'Cancel'))));
    }

    function DeviceManager({ state, busy, busyAction }) {
      const count = state.keyDeviceCount ?? 0;
      const max = state.maxKeyDevices ?? 1;
      const devices = state.devices ?? [];
      const [draft, setDraft] = useState(String(max));
      useEffect(() => { setDraft(String(max)); }, [max]);
      const applying = draft !== '' && /^\d+$/.test(draft) && Number(draft) >= 1 && Number(draft) <= 50;
      return h('div', { style: { display: 'grid', gap: 8, minWidth: 0, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2)' } },
        h('div', { style: field },
          h('span', { style: hint }, txt('密钥设备上限', 'Key device limit')),
          h('span', { style: row },
            h('input', {
              type: 'text', inputMode: 'numeric', 'aria-label': txt('密钥设备上限', 'Key device limit'),
              value: draft, maxLength: 2, disabled: busy,
              style: { ...input, width: 56 },
              onChange: e => { if (/^\d*$/.test(e.target.value)) setDraft(e.target.value); },
            }),
            h(ActionButton, {
              disabled: busy || !applying || Number(draft) === max,
              onClick: () => busyAction('deviceLimit', { value: Number(draft) }),
            }, txt('应用', 'Apply')))),
        h('p', { style: hint }, txt(`当前 ${count} / ${max} 台密钥设备。`, `${count} / ${max} key devices.`)),
        devices.length > 0 && h('div', { style: { display: 'grid', gap: 6, minWidth: 0 } },
          ...devices.map(d => h('div', { key: d.id, style: { ...row, gap: 8, minWidth: 0 } },
            h('span', { style: { ...hint, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              `${d.name || 'Device'}${d.ip ? ' · ' + d.ip : ''}`),
            h(ActionButton, {
              disabled: busy,
              onClick: () => busyAction('deviceKick', { id: d.id }),
            }, txt('断开', 'Disconnect'))))),
        count > 0 && h(ActionButton, {
          disabled: busy,
          onClick: () => busyAction('deviceKickAll'),
        }, txt('断开全部', 'Disconnect all')),
        h('p', { style: hint }, txt('只统计用固定密钥登录的设备，官方令牌登录不占名额。名额满时新登录会把最久未使用的设备挤下线。', 'Only key-based devices count; official-token sessions are unlimited. A new login signs the least recently used device out.')));
    }

    function PrefixPicker({ state, running, busy, note }) {
      const [draftChoice, setChoice] = useState(null);
      const [custom, setCustom] = useState('');
      const options = state.list || [];
      const primary = options[0]?.ip ?? 'local';
      const selected = draftChoice ?? primary;
      const prefix = selected === 'custom' ? custom
        : `http://${selected === 'local' ? '127.0.0.1' : selected}`;
      const [image, setImage] = useState('');
      const [withKey, setWithKey] = useState(false);
      const [loading, setLoading] = useState(false);
      const token = useRef(0);

      function reset() {
        token.current++;
        setLoading(false);
        setImage('');
      }

      useEffect(() => () => { token.current++; }, []);
      useEffect(() => { reset(); }, [running, prefix, busy, state.key]);
      useEffect(() => {
        if (!image) return;
        const timer = setTimeout(() => setImage(''), 60000);
        return () => clearTimeout(timer);
      }, [image]);

      async function run(showQr) {
        if (!running || busy || loading) return;
        if (showQr && image) { setImage(''); return; }
        let base;
        try { base = parsePrefix(prefix); } catch {
          return note(txt('前缀需为 HTTP 或 HTTPS 地址，不含账号、参数或片段。', 'Use an HTTP(S) address without credentials, query or fragment.'));
        }
        if (!base.port && selected !== 'custom') base.port = String(state.port || state.savedPort || '');
        const id = ++token.current;
        note('');
        setLoading(true);
        try {
          const link = withKey ? forwardLink(base, state.key) : base.href;
          if (id !== token.current) return;
          if (showQr) {
            const code = localQR(0, 'M');
            code.addData(link);
            code.make();
            setImage(code.createDataURL(6, 24));
          } else {
            await navigator.clipboard.writeText(link);
            if (id !== token.current) return;
            note(withKey ? txt('已复制免登录链接。', 'Signed link copied.') : txt('已复制不含密钥的访问地址。', 'Address copied without a key.'));
          }
        } catch {
          if (id === token.current) note(txt('生成失败，请检查固定密钥和剪贴板权限。', 'Could not build the link.'));
        } finally {
          if (id === token.current) setLoading(false);
        }
      }

      return h('div', { style: { display: 'grid', gap: 10, minWidth: 0 } },
        h('div', { style: { display: 'grid', gap: 6, minWidth: 0, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2)' } },
          h('label', { style: { ...hint, display: 'grid', gap: 6, minWidth: 0 } }, txt('自定义前缀', 'Custom URL prefix'),
            h('select', {
              value: selected, disabled: busy,
              style: { ...input, color: 'var(--dsw-alias-label-primary, CanvasText)' },
              onChange: e => { reset(); setChoice(e.target.value); },
            },
              options.map(({ ip, name }) => h('option', { key: ip, value: ip },
                name ? `${ip}（${name}）` : ip)),
              h('option', { value: 'local' }, txt('127.0.0.1（本机）', '127.0.0.1 (local)')),
              h('option', { value: 'custom' }, txt('手动输入', 'Enter manually')))),
          h('p', { style: hint }, selected === 'custom'
            ? txt('仅用于登录链接和二维码。如需端口，请在前缀中填写。', 'For links and QR codes only. Include the port if needed.')
            : txt('仅用于登录链接和二维码，不改变监听地址。', 'Only affects links and QR codes, not the listening address.'))),
        selected === 'custom' && h('input', {
          type: 'text', 'aria-label': txt('手动输入前缀', 'Enter URL prefix'),
          placeholder: 'https://dsh.example.com/', style: input,
          autoComplete: 'off', spellCheck: false, maxLength: 512, value: custom,
          onChange: e => { reset(); setCustom(e.target.value); },
        }),
        h('label', { style: { ...row, ...hint } },
          h('input', { type: 'checkbox', checked: withKey, disabled: busy, onChange: e => { reset(); note(''); setWithKey(e.target.checked); } }),
          txt('链接和二维码携带密钥', 'Include key in link and QR code')),
        h('div', { style: row },
          h(ActionButton, { variant: 'primary', disabled: !running || busy || loading, onClick: () => run(false) },
            withKey ? txt('复制免登录链接', 'Copy signed link') : txt('复制访问地址', 'Copy address')),
          h(ActionButton, { disabled: !running || busy || loading, onClick: () => run(true) }, image ? txt('隐藏二维码', 'Hide QR') : txt('生成二维码', 'Generate QR'))),
        image && h('img', {
          src: image, alt: txt('登录二维码', 'Login QR'),
          style: { width: 224, maxWidth: '100%', margin: 'auto', background: '#fff', imageRendering: 'pixelated' },
        }),
        h('p', { style: hint }, withKey ? txt('链接与二维码含固定密钥，重启后仍有效，请勿分享。', 'Links and QR codes carry a reusable key. Keep them private.')
          : txt('首次访问时输入固定密钥，或选择官方登录和设备配对。', 'Enter the fixed key on first visit, or use native sign-in and pairing.')));
    }

    function Panel({ flush = false }) {
      const state = useStatus();
      const [draftPort, setPort] = useState(null);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState('');
      const [editingPort, setEditingPort] = useState(false);

      useEffect(() => { loadStatus().then(refreshOfficial); }, []);

      const running = Boolean(state?.running);
      const nativePort = state?.nativePort ?? '—';
      const savedText = state?.savedPort ? String(state.savedPort) : '';
      const forwardPort = draftPort ?? (running ? String(state.port) : savedText);
      const officialOn = officialRow ? officialRow.enabled : Boolean(globalThis.__webConnectRemote);
      const canToggleOfficial = Boolean(officialRow && pluginApi?.setPluginEnabled);
      const enabled = officialOn || running;
      const forwarding = running || editingPort || state?.preferForward;

      async function startForwarding(restore = false) {
        const port = restore ? state.savedPort : forwardPort === '' ? 0 : Number(forwardPort);
        const result = await post('start', { port });
        if (result.error) return setNote(errors[result.error] || txt('转发启动失败。', 'Could not start forwarding.'));
        setEditingPort(false);
        setPort(null);
      }

      async function toggleOfficial() {
        if (!canToggleOfficial || busy) return;
        setBusy(true);
        setNote('');
        try {
          const turningOff = enabled;
          if (turningOff && (running || state.autoStart)) {
            const stopped = await post('stop', { rememberMode: true });
            if (stopped.error) return setNote(errors[stopped.error] || errors.plugin);
          }
          setEditingPort(false);
          setPort(null);
          if (turningOff && !officialOn) return;
          const result = await pluginApi.setPluginEnabled(officialRow.entryId, !turningOff);
          await refreshOfficial();
          if (!result?.ok) setNote(errors.plugin);
          else if (result.value?.application === 'restart-required') {
            if (!turningOff && state.preferForward) {
              const saved = await post('config', { autoStart: true, port: state.savedPort });
              if (saved.error) return setNote(errors[saved.error] || errors.plugin);
            }
            setNote(txt('已保存，重启 DSH 后生效。', 'Saved. Takes effect after a DSH restart.'));
          } else if (result.value?.application === 'failed') setNote(errors.plugin);
          else if (!turningOff && state.preferForward && officialRow?.enabled) await startForwarding(true);
        } catch {
          setNote(errors.plugin);
        } finally {
          setBusy(false);
        }
      }

      /** Open the native page, optionally carrying the official launch token. */
      async function openNative(carryToken) {
        if (busy) return;
        const tab = window.open('about:blank', '_blank');
        if (tab) tab.opener = null;
        setBusy(true);
        setNote('');
        try {
          if (!Number.isInteger(state?.nativePort)) throw Error('unavailable');
          const target = `http://127.0.0.1:${state.nativePort}/`;
          let link = target;
          if (carryToken) {
            const result = await globalThis.__webConnectRemote?.loginUrl?.();
            if (!result?.ok) throw Error('unavailable');
            const signedUrl = new URL(result.value);
            const tokens = signedUrl.searchParams.getAll('token');
            if (tokens.length !== 1 || !tokens[0]) throw Error('unavailable');
            const base = new URL(target);
            base.searchParams.set('token', tokens[0]);
            link = base.href;
          }
          if (tab) tab.location.replace(link);
          else window.location.assign(link);
        } catch {
          tab?.close();
          setNote(txt('无法读取官方登录链接。', 'Could not read the official login link.'));
        } finally {
          setBusy(false);
        }
      }

      async function send(action, extra) {
        if (busy) return;
        if ((action === 'start' || action === 'changePort') && forwardPort !== ''
          && (Number(forwardPort) < 1024 || Number(forwardPort) > 65535)) return setNote(errors.input);
        setBusy(true);
        setNote('');
        try {
          if (action === 'start') {
            setEditingPort(true);
            await startForwarding();
            return;
          }
          const value = await post(action, extra);
          if (value.error) setNote(errors[value.error] || txt('操作失败。', 'Failed.'));
          else if (action === 'key' || action === 'setKey') setNote(txt('已更新密钥，请重新复制登录链接或生成二维码。', 'Key updated. Copy a new link or generate a new QR code.'));
          else if (action === 'stop' || action === 'changePort') { setEditingPort(false); setPort(null); }
        } catch {
          setNote(txt('状态未知，请刷新。', 'Unknown state. Refresh.'));
        } finally {
          setBusy(false);
        }
      }

      if (!state) {
        return h('section', { style: flush ? flushCard : card },
          h('h3', { style: heading }, txt('远程 Web 访问', 'Remote Web access')),
          h(ActionButton, { onClick: loadStatus }, txt('刷新状态', 'Refresh')));
      }

      return h('section', { style: flush ? flushCard : card },
        h('div', { style: field },
          h('h3', { style: heading }, txt('远程 Web 访问', 'Remote Web access')),
          h(Switch, {
            label: txt('远程 Web 访问', 'Remote Web access'),
            checked: enabled, disabled: busy || !canToggleOfficial,
            onToggle: toggleOfficial,
          })),
        !canToggleOfficial && h('p', { style: hint }, txt('当前环境无法切换官方插件。', 'This environment cannot toggle the official plugin.')),
        officialOn && pairing.requests.length > 0 && h('div', {
          style: { display: 'grid', gap: 8, padding: 10, borderRadius: 'var(--dsw-radius-md, 8px)',
            border: '0.5px solid var(--dsw-alias-state-warn-primary, #d97706)' },
        },
          h('span', { style: hint }, txt('有设备请求配对，核对下面的配对码后批准：', 'A device is pairing. Compare the code, then approve:')),
          ...pairing.requests.map(item => h('div', { style: { ...field, gap: 8 } },
            h('span', { style: { ...mono, fontSize: 16, letterSpacing: 2 } },
              item.code.length === 8 ? `${item.code.slice(0, 4)} ${item.code.slice(4)}` : item.code),
            h('span', { style: row },
              h(ActionButton, {
                variant: 'primary', disabled: busy,
                onClick: async () => {
                  const outcome = await decidePairing(item.id, 'allow');
                  setNote(outcome === 'approved'
                    ? txt('已批准该设备。', 'Device approved.')
                    : txt('该请求已失效。', 'That request is no longer available.'));
                },
              }, txt('批准', 'Approve')),
              h(ActionButton, {
                disabled: busy,
                onClick: async () => {
                  const outcome = await decidePairing(item.id, 'deny');
                  setNote(outcome === 'denied'
                    ? txt('已拒绝该设备。', 'Device denied.')
                    : txt('该请求已失效。', 'That request is no longer available.'));
                },
              }, txt('拒绝', 'Deny')))))),
        enabled && h('div', { style: { display: 'grid', gap: 12, minWidth: 0 } },
          h('label', { style: field },
            h('span', { style: hint }, txt('连接方式', 'Connection mode')),
            h('select', {
              style: { ...input, width: 'auto', maxWidth: '100%' }, disabled: busy || (running && editingPort),
              value: forwarding ? 'lan' : 'local',
              onChange: e => send(e.target.value === 'lan' ? 'start' : 'stop'),
            }, h('option', { value: 'lan' }, txt('局域网访问', 'LAN access')),
               h('option', { value: 'local' }, txt('仅本机访问', 'Local only')))),
          forwarding && h('p', { style: hint }, txt('转发监听所有 IPv4 网卡，包括公网网卡。地址前缀仅用于链接和二维码。', 'Forwarding listens on all IPv4 interfaces, including public ones. The prefix only affects links and QR codes.')),
          !forwarding && h('div', { style: field },
            h('span', { style: hint }, txt('官方端口', 'Native port')),
            h('span', { style: mono }, String(nativePort))),
          forwarding && h('div', { style: field },
            h('span', { style: hint }, txt('转发端口', 'Forward port')),
            h('div', { style: row },
              running && !editingPort ? h('span', { style: mono }, forwardPort) : h('input', {
                type: 'text', inputMode: 'numeric', value: forwardPort, maxLength: 5,
                'aria-label': txt('转发端口', 'Forward port'), placeholder: txt('随机', 'Random'),
                disabled: busy, style: { ...input, width: 88 },
                onChange: e => { if (/^\d*$/.test(e.target.value)) setPort(e.target.value); },
              }),
              !running ? h(ActionButton, { disabled: busy, onClick: () => send('start') }, txt('启动转发', 'Start forwarding'))
                : !editingPort ? h(ActionButton, { disabled: busy, onClick: () => { setNote(''); setPort(savedText); setEditingPort(true); } }, txt('修改', 'Edit'))
                : h(ActionButton, { variant: 'primary', disabled: busy, onClick: () => send('changePort', { port: Number(forwardPort), currentPort: state.port }) }, txt('保存', 'Save')),
              running && editingPort && h(ActionButton, { disabled: busy, onClick: () => { setNote(''); setPort(null); setEditingPort(false); } }, txt('取消', 'Cancel')))),
          running && editingPort && h('p', { style: hint }, txt('填写 1024–65535，留空随机分配。切换端口后设备需重新连接。', 'Use 1024–65535 or leave blank for a random port. Devices must reconnect after the port changes.')),
          forwarding && !running && h('p', { style: hint }, txt('转发未启动。端口留空可随机分配。', 'Forwarding is off. Leave the port blank for a random port.')),
          !forwarding && h('div', { style: row },
            h(ActionButton, { disabled: !Number.isInteger(state.nativePort) || busy, onClick: () => openNative(false) }, txt('打开本地页面', 'Open local page')),
            h(ActionButton, { variant: 'primary', disabled: !Number.isInteger(state.nativePort) || busy || !globalThis.__webConnectRemote?.loginUrl, onClick: () => openNative(true) }, txt('免登录打开', 'Open signed in'))),
          running && h(PrefixPicker, { state, running, busy, note: setNote })),
        state.startupError && !note && h('p', { style: hint, role: 'alert' }, errors[state.startupError] || txt('转发启动失败，请重试。', 'Forwarding failed. Try again.')),
        flush ? h('p', { style: hint }, txt('在「设置 → 远程 Web 访问」管理密钥和设备。', 'Manage keys and devices in Settings → Remote Web access.'))
          : h(KeySettings, { state, busy, send }),
        note && h('p', { style: hint, role: 'status' }, note),
        !flush && h(DeviceManager, { state, busy, busyAction: send }));
    }

    function PhoneIcon() {
      return h('svg', {
        width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('rect', { x: 6, y: 2, width: 12, height: 20, rx: 3 }), h('path', { d: 'M11 18.5h2' }));
    }

    function PhoneLauncher({ wide }) {
      const state = useStatus();
      const [open, setOpen] = useState(false);
      const dialog = useRef(null);
      const anchor = useRef(null);
      const [avatarRow, setAvatarRow] = useState(null);

      useEffect(() => { loadStatus().then(refreshOfficial); }, []);
      useEffect(() => {
        if (!wide || !createPortal) { setAvatarRow(null); return; }
        const footer = anchor.current?.closest('[data-slot="sidebar.footer.action"]');
        if (!footer) return;
        let scope = footer.parentElement;
        const selector = '[data-slot="settings.launcher"]';
        for (let i = 0; i < 3 && scope?.parentElement && !scope.querySelector(selector); i++) {
          scope = scope.parentElement;
        }
        if (!scope) return;
        const sync = () => {
          const next = scope.querySelector(selector)?.parentElement ?? null;
          setAvatarRow(prev => (prev === next ? prev : next));
        };
        sync();
        if (typeof MutationObserver === 'undefined') return;
        const observer = new MutationObserver(sync);
        observer.observe(scope, { childList: true, subtree: true });
        return () => observer.disconnect();
      }, [wide]);
      useEffect(() => {
        const node = dialog.current;
        if (!node) return;
        if (open && !node.open) node.showModal();
        if (!open && node.open) node.close();
      }, [open]);

      const running = Boolean(state?.running);
      const active = running || Boolean(officialRow?.enabled || globalThis.__webConnectRemote);
      const waiting = pairing.requests.length;
      const label = waiting
        ? txt(`远程 Web 访问（${waiting} 个设备等待配对）`, `Remote Web access (${waiting} device(s) pairing)`)
        : active ? txt('远程 Web 访问（已开启）', 'Remote Web access (on)') : txt('远程 Web 访问', 'Remote Web access');
      const placed = wide && avatarRow;
      const size = placed ? 32 : wide ? 32 : 36;
      const button = h('button', {
          type: 'button', title: label, 'aria-label': label, 'aria-haspopup': 'dialog', 'aria-expanded': open,
          onClick: () => setOpen(true),
          style: {
            position: 'relative', display: 'grid', flex: 'none', placeItems: 'center', width: size, height: size,
            marginRight: placed ? 2 : 0,
            padding: 0, border: 0, background: 'transparent', cursor: 'pointer',
            borderRadius: 'var(--dsw-radius-md, 8px)',
            color: active
              ? 'var(--dsw-alias-state-business-primary, #2563eb)'
              : 'var(--dsw-alias-label-secondary, inherit)',
            opacity: active ? 1 : 0.75,
          },
        },
        h(PhoneIcon),
        waiting > 0 && h('span', {
          'aria-hidden': true,
          style: {
            position: 'absolute', top: 3, right: 3, minWidth: 8, height: 8, borderRadius: 999,
            background: 'var(--dsw-alias-state-warn-primary, #d97706)',
          },
        }));
      return h('span', { ref: anchor, style: { display: placed ? 'contents' : 'inline-flex' } },
        placed ? createPortal(button, avatarRow) : button,
        h('dialog', {
          ref: dialog,
          'aria-label': label,
          style: {
            padding: 0, width: 'min(440px, 92vw)', maxHeight: '85vh', border: 'none',
            borderRadius: 'var(--dsw-radius-xl, 16px)',
            background: 'var(--dsw-alias-bg-elevated, Canvas)',
            color: 'var(--dsw-alias-label-primary, CanvasText)',
          },
          onClose: () => setOpen(false),
          onClick: e => { if (e.target === dialog.current) setOpen(false); },
        }, h('div', { style: { padding: 16 } }, h(Panel, { flush: true }))));
    }

    return {
      inject: ['slots', 'locale', 'remote'],
      apply(ctx) {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['remote.pluginManager'], scope => {
            pluginApi = scope.remote.pluginManager;
            publish();
            scope.effect(() => () => { if (pluginApi === scope.remote.pluginManager) pluginApi = null; });
          });
          ctx.inject(['remote.remoteConnection'], scope => {
            globalThis.__webConnectRemote = scope.remote.remoteConnection;
            publish();
            pollPairing();
            scope.effect(() => () => {
              stopPairing();
              globalThis.__webConnectRemote = null;
              publish();
            });
          });
        }
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'web-connect-phone', order: 50,
        }, PhoneLauncher));
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'web-connect', order: 26,
          label: () => txt('远程 Web 访问', 'Remote Web access'),
        }, Panel));
      },
    };
  },
});
