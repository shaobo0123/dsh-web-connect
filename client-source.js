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
    const signed = { official: true, forward: true };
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
      input: txt('端口需为 1024 到 65535。', 'Use a port from 1024 to 65535.'),
      network: txt('没有找到可用的局域网地址。', 'No LAN address found.'),
      busy: txt('操作进行中，请稍候。', 'Busy, try again.'),
      storage: txt('无法保存设置。', 'Could not save settings.'),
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
          ...devices.map(d => h('div', { style: { ...row, gap: 8, minWidth: 0 } },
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

    function PrefixPicker({ state, running, busy, note, port, setPort, changeKey, actions }) {
      const [draftChoice, setChoice] = useState(null);
      const [custom, setCustom] = useState('');
      const options = state.list || [];
      // The dropdown stores the address itself, so the default is the panel's
      // primary address and the prefix is built from whatever is selected.
      const bound = running && state.lanUrl ? new URL(state.lanUrl).hostname : '';
      const known = [bound, state.lanIp].filter(Boolean);
      const primary = known.find(ip => options.some(item => item.ip === ip))
        ?? options[0]?.ip ?? 'local';
      const selected = draftChoice ?? primary;
      const prefix = selected === 'custom' ? custom
        : `http://${selected === 'local' ? '127.0.0.1' : selected}`;
      const [image, setImage] = useState('');
      const [loading, setLoading] = useState(false);
      const token = useRef(0);

      function reset() {
        token.current++;
        setLoading(false);
        setImage('');
        note('');
      }

      useEffect(() => () => { token.current++; }, []);
      useEffect(() => { reset(); }, [running, prefix, busy]);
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
          const link = forwardLink(base, state.key);
          if (id !== token.current) return;
          if (showQr) {
            const code = localQR(0, 'M');
            code.addData(link);
            code.make();
            setImage(code.createDataURL(6, 24));
          } else {
            await navigator.clipboard.writeText(link);
            if (id !== token.current) return;
            note(txt('已复制登录链接。', 'Login link copied.'));
          }
        } catch {
          if (id === token.current) note(txt('生成失败，请检查固定密钥和剪贴板权限。', 'Could not build the link.'));
        } finally {
          if (id === token.current) setLoading(false);
        }
      }

      return h('div', { style: { display: 'grid', gap: 10, minWidth: 0 } },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 88px', gap: 10, minWidth: 0 } },
          h('label', { style: { ...hint, display: 'grid', gap: 6, minWidth: 0 } }, txt('地址前缀', 'URL prefix'),
            h('select', {
              value: selected, disabled: busy,
              style: { ...input, color: 'var(--dsw-alias-label-primary, CanvasText)' },
              onChange: e => { reset(); setChoice(e.target.value); },
            },
              options.map(({ ip, name }) => h('option', { key: ip, value: ip },
                name ? `${ip}（${name}）` : ip)),
              h('option', { value: 'local' }, txt('127.0.0.1（本机）', '127.0.0.1 (local)')),
              h('option', { value: 'custom' }, txt('自定义', 'Custom')))),
          h('label', { style: { ...hint, display: 'grid', gap: 6, minWidth: 0 } }, txt('转发端口', 'Forward port'),
            h('input', {
              type: 'text', inputMode: 'numeric', value: port, maxLength: 5,
              placeholder: txt('随机', 'Random'), disabled: running || busy,
              title: running ? txt('关闭后可修改。', 'Stop to change.') : txt('留空表示随机分配。', 'Leave empty for a random port.'),
              style: input,
              onChange: e => { if (/^\d*$/.test(e.target.value)) setPort(e.target.value); },
            }))),
        selected === 'custom' && h('input', {
          type: 'text', 'aria-label': txt('自定义前缀', 'Custom URL prefix'),
          placeholder: 'https://dsh.example.com/', style: input,
          autoComplete: 'off', spellCheck: false, maxLength: 512, value: custom,
          onChange: e => { reset(); setCustom(e.target.value); },
        }),
        h('div', { style: { ...field, ...actions } },
          h('span', { style: hint }, txt('固定密钥', 'Fixed key')),
          h('span', { style: row },
            h('span', { style: mono }, state.key ? `${state.key.slice(0, 8)}…` : '—'),
            h(ActionButton, { disabled: busy, onClick: changeKey }, txt('更换密钥', 'New key')))),
        h('div', { style: { ...row, ...actions } },
          h(ActionButton, { variant: 'primary', disabled: !running || busy || loading, onClick: () => run(false) },
            txt('复制登录链接', 'Copy login link')),
          h(ActionButton, { disabled: !running || busy || loading, onClick: () => run(true) }, image ? txt('隐藏二维码', 'Hide QR') : txt('生成二维码', 'Generate QR'))),
        image && h('img', {
          src: image, alt: txt('登录二维码', 'Login QR'),
          style: { width: 224, maxWidth: '100%', margin: 'auto', background: '#fff', imageRendering: 'pixelated' },
        }),
        h('p', { style: hint }, txt('链接与二维码含固定密钥，重启后仍有效，请勿分享。', 'Links and QR codes carry a reusable key. Keep them private.')));
    }

    function Panel({ flush = false }) {
      const state = useStatus();
      const [draftPort, setPort] = useState('');
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState('');
      const [choice, setChoice] = useState(null);

      useEffect(() => { loadStatus().then(refreshOfficial); }, []);

      const running = Boolean(state?.running);
      const nativePort = state?.nativePort ?? '—';
      const savedText = state?.savedPort ? String(state.savedPort) : '';
      const forwardPort = running ? String(state.port) : draftPort || savedText;
      const officialOn = officialRow ? officialRow.enabled : Boolean(globalThis.__webConnectRemote);
      const canToggleOfficial = Boolean(officialRow && pluginApi?.setPluginEnabled);
      const forwardEnabled = officialOn;
      const forwardLocked = busy || !forwardEnabled;
      const dimmed = enabled => ({
        opacity: enabled ? 1 : 0.45,
        pointerEvents: enabled ? 'auto' : 'none',
      });

      async function toggleOfficial() {
        if (!canToggleOfficial || busy) return;
        setBusy(true);
        setNote('');
        try {
          const turningOff = officialRow.enabled;
          const result = await pluginApi.setPluginEnabled(officialRow.entryId, !turningOff);
          if (turningOff && running) {
            try { await post('stop'); } catch {}
          }
          await refreshOfficial();
          if (!result?.ok) setNote(errors.plugin);
          else if (result.value?.application === 'restart-required') {
            setNote(txt('已保存，重启 DSH 后生效。', 'Saved. Takes effect after a DSH restart.'));
          } else if (result.value?.application === 'failed') setNote(errors.plugin);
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
        if (action === 'start' && !officialOn && officialRow) {
          return setNote(txt('先打开官方远程连接。', 'Turn on the official remote connection first.'));
        }
        setBusy(true);
        setNote('');
        try {
          const value = await post(action, extra);
          if (!value.error) { if (!['config', 'deviceLimit', 'deviceKick', 'deviceKickAll'].includes(action)) setPort(''); }
          else setNote(errors[value.error] || txt('操作失败。', 'Failed.'));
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

      const selection = choice ?? (state.autoStart && state.savedSelection ? state.savedSelection : 'auto');
      const target = selection === 'auto' ? (state.lanIp || 'local') : selection;

      return h('section', { style: flush ? flushCard : card },
        h('div', { style: field },
          h('h3', { style: heading }, txt('远程 Web 访问', 'Remote Web access')),
          h('span', { style: hint }, officialOn || running ? txt('已开启', 'On') : txt('已关闭', 'Off'))),
        h('div', { style: field },
          h('span', { style: hint }, txt('DSH 官方远程连接', 'Official remote connection')),
          h(Switch, {
            label: txt('DSH 官方远程连接', 'Official remote connection'),
            checked: officialOn, disabled: busy || !canToggleOfficial,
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
        h('div', { style: { display: 'grid', gap: 8, minWidth: 0, ...dimmed(officialOn) } },
          h('div', { style: field },
            h('span', { style: hint }, txt('官方端口', 'Native port')),
            h('span', { style: mono }, String(nativePort))),
          h('div', { style: field },
            h('span', { style: hint }, txt('携带令牌打开（每次启动随机生成）', 'Open with token (new on every launch)')),
            h(Switch, {
              label: txt('携带令牌打开（每次启动随机生成）', 'Open with token (new on every launch)'),
              checked: signed.official, disabled: busy,
              onToggle: () => { signed.official = !signed.official; publish(); },
            })),
          h('div', { style: row },
            h(ActionButton, {
              variant: 'primary',
              disabled: !Number.isInteger(state?.nativePort) || busy,
              onClick: () => openNative(signed.official),
            }, txt('打开本地页面', 'Open local page')))),
        h('div', { style: { height: 0, borderTop: '1px solid var(--dsw-alias-border-l2)' } }),
        h('div', { style: { ...field, ...dimmed(forwardEnabled) } },
          h('span', { style: hint }, txt('端口转发', 'Port forwarding')),
          h(Switch, {
            label: txt('端口转发', 'Port forwarding'), checked: running, disabled: forwardLocked,
            onToggle: () => running ? send('stop') : send('start', { port: forwardPort === '' ? 0 : Number(forwardPort), selection: target }),
          })),
        !forwardEnabled && h('p', { style: hint }, txt('先打开上面的官方远程连接。', 'Turn on the official remote connection first.')),
        h('div', { style: dimmed(forwardEnabled) },
          h(PrefixPicker, {
            state, running, busy: busy || !forwardEnabled, note: setNote, port: forwardPort, setPort,
            dimActions: !running,
            actions: dimmed(running),
            changeKey: async () => {
              if (busy) return;
              setBusy(true);
              setNote('');
              try {
                const next = await post('key');
                setNote(next.error ? errors[next.error] : txt('已更换固定密钥，旧链接失效。', 'Key replaced; old links stop working.'));
              } catch {
                setNote(txt('状态未知，请刷新。', 'Unknown state. Refresh.'));
              } finally {
                setBusy(false);
              }
            },
          })),
        state.startupError && !note && h('p', { style: hint, role: 'alert' }, txt('自动开启失败，请检查转发端口。', 'Auto-start failed. Check the forward port.')),
        h(DeviceManager, { state, busy, busyAction: send }),
        note && h('p', { style: hint, role: 'status' }, note));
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
            pollPairing();
            scope.effect(() => () => {
              stopPairing();
              globalThis.__webConnectRemote = null;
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
