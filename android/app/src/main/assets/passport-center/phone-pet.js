/* Native Android pet page adapter. Its simulated host is entirely in this WebView. */
(() => {
  'use strict';
  const key = 'passport-phone-pet-v1';
  const make = (tag, id, parent, text) => {
    const el = document.createElement(tag);
    if (id) el.id = id;
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  };
  document.documentElement.classList.add('phone-pet');
  const settings = make('div', 'phone-pet-tools', document.body);
  settings.setAttribute('aria-label', '手机宠物设置');
  const choose = (text, id) => {
    const label = make('label', '', settings, text);
    return make('select', id, label);
  };
  const characters = choose('伙伴', 'phone-pet-char');
  const skins = choose('外观', 'phone-pet-skin');
  const rename = make('label', '', settings, '昵称');
  const name = make('input', 'phone-pet-name', rename);
  name.type = 'text';
  name.maxLength = 16;
  name.autocomplete = 'off';
  const soundLabel = make('label', 'phone-pet-sound-label', settings, '互动音效');
  const sound = make('input', 'phone-pet-sound', soundLabel);
  sound.type = 'checkbox';
  const actions = make('div', 'phone-pet-actions', document.body);
  actions.setAttribute('aria-label', '宠物互动');
  const info = make('p', 'phone-pet-info', actions, '正在加载本机宠物…');
  info.setAttribute('role', 'status');
  const fallback = make('div', 'phone-pet-fallback', document.body);
  fallback.hidden = true;
  fallback.setAttribute('role', 'img');
  const buttons = [];
  const addAction = (caption, action) => {
    const button = make('button', '', actions, caption);
    button.type = 'button';
    button.disabled = true;
    button.addEventListener('click', () => {
      if (ready && !document.hidden) send({type: 'action', action});
    });
    buttons.push(button);
  };
  addAction('摸摸头', 'pet');
  addAction('招牌动作', 'signature');
  addAction('喂一口', 'eat');
  addAction('打个盹', 'sleep');

  let callback = null;
  let ready = false;
  let database = null;
  let config = null;
  for (const el of [characters, skins, name, sound]) el.disabled = true;
  function send(data) {
    if (callback) callback({data});
  }
  function showFallback() {
    if (ready) return;
    fallback.hidden = false;
    info.textContent = '此设备暂不能显示 3D，已改为静态伙伴。';
    updatePortrait();
  }
  const startup = window.setTimeout(showFallback, 3000);

  function activate() {
    if (!config || !callback || !ready) return;
    window.clearTimeout(startup);
    fallback.hidden = true;
    info.textContent = '离线、仅在应用内。也可直接点宠物。';
    for (const button of buttons) button.disabled = false;
    apply();
  }

  const transport = Object.freeze({
    addEventListener(type, listener) {
      if (type === 'message' && typeof listener === 'function' && !callback) callback = listener;
    },
    postMessage(event) {
      // Ignore hits, drag, desktop configuration, hotkeys, and other host messages.
      if (event && event.type === 'ready') {
        ready = true;
        activate();
      }
    },
  });
  const chrome = window.chrome || (window.chrome = {});
  Object.defineProperty(chrome, 'webview', {value: transport});
  // The native app exposes only the controls above, never the desktop overlay menu.
  window.addEventListener('contextmenu', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  function load(meta, order) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) {}
    const chars = {};
    const names = {};
    for (const id of order) {
      chars[id] = meta[id].skins.some(s => s.id === saved?.skins?.[id])
        ? saved.skins[id] : meta[id].skins[0].id;
      names[id] = typeof saved?.names?.[id] === 'string' ? saved.names[id].trim().slice(0, 16) : '';
    }
    return {
      character: order.includes(saved?.character) ? saved.character : order[0],
      skins: chars, names, sound: saved?.sound === true
    };
  }
  function apply() {
    if (!config) return;
    send({type:'config', config:{
      enabled:true, character:config.character, skins:{...config.skins}, pet_names:{...config.names},
      sound:config.sound, on_voice:false, on_typing:false, hotkey:false, hardware_sync:false,
      display_mode:'always', click_through:false,
      idle_fidgets: !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    }});
  }
  function updatePortrait() {
    if (!database || !config) return;
    const {meta, order} = database;
    const col = order.indexOf(config.character);
    const row = meta[config.character].skins.findIndex(s => s.id === config.skins[config.character]);
    fallback.style.backgroundPosition = (100*col/(order.length-1)) + '% ' + (100*row/3) + '%';
    fallback.setAttribute('aria-label', config.names[config.character] || meta[config.character].defaultName);
  }
  function save() {
    try { localStorage.setItem(key, JSON.stringify(config)); }
    catch (_) { info.textContent = '当前宠物设置未能保存，下次打开可能恢复默认。'; }
    apply();
    updatePortrait();
  }
  function options(select, array) {
    select.replaceChildren();
    for (const it of array) {
      const option = make('option', '', select, it.label);
      option.value = it.id;
    }
  }
  function showCurrent() {
    const {meta} = database;
    const id = config.character;
    characters.value = id;
    options(skins, meta[id].skins);
    skins.value = config.skins[id];
    name.placeholder = meta[id].defaultName;
    name.value = config.names[id];
    sound.checked = config.sound;
    updatePortrait();
  }

  import('/assets/pet/pet_characters.js').then(({CHARACTER_META: meta, CHARACTER_ORDER: order}) => {
    database = {meta, order};
    config = load(meta, order);
    options(characters, order.map(id => ({id, label: meta[id].defaultName})));
    showCurrent();
    for (const el of [characters, skins, name, sound]) el.disabled = false;
    characters.addEventListener('change', () => {
      if (!order.includes(characters.value)) return;
      config.character = characters.value;
      showCurrent();
      save();
    });
    skins.addEventListener('change', () => {
      if (!meta[config.character].skins.some(s => s.id === skins.value)) return;
      config.skins[config.character] = skins.value;
      save();
    });
    function saveName() {
      const clean = name.value.trim().slice(0,16);
      if (config.names[config.character] !== clean) {
        config.names[config.character] = clean;
        save();
      }
    }
    name.addEventListener('change', saveName);
    name.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); saveName(); name.blur(); }
    });
    sound.addEventListener('change', () => {
      config.sound = sound.checked;
      save();
    });
    activate();
  }).catch(showFallback);
})();
