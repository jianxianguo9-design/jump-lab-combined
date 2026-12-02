const $ = id => document.getElementById(id);
const mapHome = location.origin + '/map/';
const state = { items: [], next: null, request: 0, amap: null, markers: [], picking: null };
const statusNames = { pending: '待核实', verified: '已核实', hidden: '已下架', rejected: '未通过', approved: '已通过', closed: '已结束', duplicate: '重复点位' };
const crowdNames = { quiet: '人少 · 有空筐', rotation: '一般 · 需要轮换', busy: '拥挤 · 有对抗或排队' };
const visitPeriods = [['morning', '上午'], ['afternoon', '下午'], ['evening', '晚上']];
const chinaTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

async function api(path, options) {
  const response = await fetch('/map' + path, options);
  const data = await response.json().catch(() => ({}));
  if (data.trainingRequired) location.assign('/map/training-notice' + (location.pathname === '/map/admin' ? '?next=admin' : ''));
  if (!response.ok) {
    const error = new Error(data.error || '连接失败，请稍后重试。');
    error.accountRequired = Boolean(data.accountRequired);
    throw error;
  }
  return data;
}

function accountDisplay(config) {
  state.phoneLogin = config.phoneLogin;
  state.account = config.account;
  $('phone-login').hidden = !config.phoneLogin || Boolean(config.account);
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3800);
}

function openDialog(title, html) {
  if (state.picking) clearPick();
  $('dialog-title').textContent = title;
  $('dialog-body').innerHTML = html;
  if (!$('dialog').open) $('dialog').showModal();
  $('dialog').scrollTop = 0;
}

function button(label, action, kind = 'secondary') {
  return '<button type="button" class="' + kind + '" data-action="' + action + '">' + label + '</button>';
}

function measurementAction(item) {
  if (item.measurement === 'pending') return '<span class="badge">视频待审核</span>';
  if (item.measurement === 'rejected') return button('补拍测量视频', 'measure');
  if (item.measurement === 'new') return button('提交测量视频', 'measure');
  return '';
}

function photos(item) {
  return [item.photo, item.verified_photo].filter(Boolean).map((name, index) =>
    '<img class="photo" loading="lazy" alt="' + (index ? '核实现场照片' : '球场照片') +
    '" src="/map/media/' + encodeURIComponent(name) + '">').join('');
}

function navigation(item) {
  if (item.lat != null && item.lng != null) {
    const point = new URLSearchParams({
      position: item.lng + ',' + item.lat, name: item.name, src: 'aikuangditu',
      coordinate: item.coords === 'wgs84' ? 'wgs84' : 'gaode', callnative: '0',
    });
    return 'https://uri.amap.com/marker?' + point;
  }
  const args = new URLSearchParams({ keywords: item.address, city: item.city, src: 'aikuangditu', callnative: '0' });
  return 'https://uri.amap.com/search?' + args;
}

function card(item) {
  const badge = item.repair_case ? ' paused' : item.status === 'verified' ? ' verified' : '';
  return '<article class="card" id="court-' + escape(item.id) + '">' +
    '<div class="card-heading"><h3>' + escape(item.name) + '</h3><span class="badge' + badge + '">' +
    (item.repair_case ? '疑似损坏 · 暂停使用' : statusNames[item.status]) + '</span></div><p class="muted">' + escape(item.city) + ' · ' + escape(item.address) +
    '</p><p>' + escape(item.hoop) + '</p><p><span class="court-height">' +
    (item.height ? item.height + ' cm' : '筐高未知') + '</span>' + escape(item.method === '未知' ? '' : item.method + ' · ') +
    escape(item.access) + '</p>' + (item.uploader ? '<p class="hint">上传者 ' + escape(item.uploader) + '</p>' : '') +
    '<div class="card-actions">' + button('详情', 'detail') +
    measurementAction(item) + '</div></article>';
}

async function refresh(append = false) {
  const request = ++state.request;
  const params = new URLSearchParams(new FormData($('filters')));
  if (append && state.next) params.set('before', state.next);
  $('more').disabled = true;
  try {
    const result = await api('/api/courts?' + params);
    if (state.request !== request) return;
    state.items = append ? [...state.items, ...result.items] : result.items;
    state.next = result.next;
    $('result-count').textContent = state.items.length ? '已显示 ' + state.items.length + ' 个篮筐' : '';
    const filtered = ['q', 'height', 'status'].some(key => params.get(key));
    $('court-list').innerHTML = state.items.length ? state.items.map(card).join('') :
      '<div class="empty"><h3>' + (filtered ? '没有匹配的球场' : '等你标出第一个矮筐') +
      '</h3><p>' + (filtered ? '试试其他城市、筐高或核实状态。' : '全国各地都可以上传。' ) +
      '</p><div class="card-actions">' + button('上传矮筐', 'upload', 'primary') + '</div></div>';
    $('more').hidden = !state.next;
    await updateMarkers();
  } catch (error) {
    if (state.request !== request) return;
    if (append) toast(error.message);
    else $('court-list').innerHTML = '<div class="empty"><h3>' + escape(error.message) +
      '</h3><div class="card-actions">' + button('重试', 'retry') + '</div></div>';
  } finally {
    $('more').disabled = false;
  }
}

function details(item) {
  const paused = Boolean(item.repair_case);
  openDialog(item.name, '<p>' + escape(item.city) + ' · ' + escape(item.address) + '</p><p>' + escape(item.hoop) +
    '</p><p>' + (item.height ? item.height + ' cm · ' + escape(item.method) : '筐高未知') + ' · ' +
    escape(item.access) + ' · ' + statusNames[item.status] + '</p>' +
    (item.uploader ? '<p class="hint">上传者 ' + escape(item.uploader) + '</p>' : '') +
    (paused ? '<p class="detail-safety"><strong>疑似损坏，暂停使用。</strong> 等场地方现场验收后再恢复推荐。</p>' : '') +
    (item.notes ? '<p>' + escape(item.notes) + '</p>' : '') + photos(item) +
    (item.status === 'pending' ? '<p class="hint">通过审核后展示现场照片。</p>' : '') +
    (paused ? '' : '<section class="detail-section"><h3>什么时候人少？</h3><div id="visit-summary" aria-live="polite"><p class="hint">正在读取到场反馈…</p></div>' +
      '<div class="card-actions">' + button('反馈到场人流', 'visit') + '</div></section>' +
      '<p class="detail-safety"><strong>扣篮时严禁抓框。</strong> 先检查篮架和落地区域。有人打球时先沟通、轮换，别长时间占用半场。 <a href="/map/training-notice">训练须知</a></p>') +
    '<div class="card-actions">' + (paused ? button('提交完工凭证', 'repair', 'primary') :
      '<a class="secondary" target="_blank" rel="noopener" href="' + escape(navigation(item)) +
      '">在高德查地址</a>' + measurementAction(item) +
      button('报告篮筐损坏', 'damage', 'danger')) + '</div>' +
    '<details class="repair-guide"><summary>报修和报销怎么处理？</summary>' +
    '<p>扣友可上报、协助联系场地方，并上传完工凭证。维修由场地方安排，现场验收通过后才恢复推荐。</p>' +
    '<p>如需补贴，请先和场地方及网站方确认维修项目、金额上限和收款方。凭证供审核留档，费用按事前约定和付款凭证处理。</p></details>');
  const body = $('dialog-body');
  body.querySelector('[data-action=measure]')?.addEventListener('click', () => measurementForm(item));
  body.querySelector('[data-action=visit]')?.addEventListener('click', () => visitForm(item));
  body.querySelector('[data-action=damage]')?.addEventListener('click', () => repairForm(item, 'damage'));
  body.querySelector('[data-action=repair]')?.addEventListener('click', () => repairForm(item, 'repair'));
  if (!paused) showVisits(item, $('visit-summary'));
}

async function showVisits(item, region) {
  try {
    const { latest, slots, paused } = await api('/api/visits?courtId=' + encodeURIComponent(item.id));
    if (!region.isConnected) return;
    if (paused) {
      await refresh();
      const current = state.items.find(row => row.id === item.id);
      if (region.isConnected && current?.repair_case) details(current);
      else if (region.isConnected) $('dialog').close();
      return;
    }
    const groups = [['weekday', '工作日'], ['weekend', '周末']].map(([kind, label]) =>
      '<tr><th scope="row">' + label + '</th>' + visitPeriods.map(([period]) => {
        const slot = slots.find(row => row.dayKind === kind && row.period === period);
        return '<td>' + (slot?.usual ? escape(crowdNames[slot.usual]) : '反馈不足') +
          (slot?.samples ? '<small>' + escape(slot.samples) + ' 条反馈</small>' : '') + '</td>';
      }).join('') + '</tr>').join('');
    region.innerHTML = (latest ? '<p>最近到场反馈 <strong>' + escape(crowdNames[latest.crowd]) +
      '</strong><br><span class="hint">' + escape(chinaTime.format(latest.observed_at * 1000)) + '（北京时间）</span></p>' :
      '<p class="hint">还没有近期到场反馈。</p>') +
      '<table class="visits-table"><caption class="sr-only">常见人流时段</caption><thead><tr><td></td>' +
      visitPeriods.map(([, label]) => '<th scope="col">' + label + '</th>').join('') + '</tr></thead><tbody>' +
      groups + '</tbody></table><p class="hint">近 60 天的扣友反馈，仅供错峰参考。上午为 12 点前，下午为 12–18 点，晚上为 18 点后。</p>';
  } catch (error) {
    if (region.isConnected) region.textContent = error.message;
  }
}

function visitForm(item) {
  const parts = Object.fromEntries(chinaTime.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  const now = parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
  openDialog('反馈到场人流', '<form class="entry-form"><p class="hint">' + escape(item.name) + ' · ' +
    escape(item.hoop) + '。请选择这个篮筐附近实际看到的情况。</p>' +
    '<label>到场时间（北京时间）<input name="observedAt" type="datetime-local" required value="' + now + '"></label>' +
    '<label>当时有多拥挤？<select name="crowd" required><option value="">请选择</option>' +
    Object.entries(crowdNames).map(([value, label]) => '<option value="' + value + '">' + label + '</option>').join('') +
    '</select></label><p class="error" role="alert" hidden></p><div class="card-actions">' +
    '<button class="primary">提交反馈</button>' + button('返回详情', 'back') + '</div></form>');
  bindCourtFeedback(item, '/api/visits', '已记录这次到场反馈。');
}

function repairForm(item, kind) {
  const completion = kind === 'repair';
  openDialog(completion ? '提交完工凭证' : '报告篮筐损坏',
    '<form class="entry-form"><p class="hint">' + escape(item.name) + ' · ' + escape(item.hoop) + '</p>' +
    (completion ? '<p class="hint">请说明由哪家场地方安排维修，以及完工情况。恢复开放须经场地方现场验收。</p>' :
      '<p class="detail-safety">发现松动、歪斜或破裂时，停止使用并通知场地方。请在安全位置拍摄，严禁抓框试验。</p>') +
    '<label>' + (completion ? '完工说明' : '损坏情况') +
    '<textarea name="notes" rows="3" maxlength="500" required placeholder="' +
    (completion ? '例如 物业安排更换篮圈，已完工' : '例如 靠入口的矮筐篮圈歪斜') + '"></textarea></label>' +
    '<label>现场照片或短视频' + (completion ? '' : '（选填）') +
    '<input name="file" type="file" accept="image/*,video/mp4,video/quicktime,.mov,.mp4"' +
    (completion ? ' required' : '') + '></label>' +
    '<p class="hint">照片会自动压缩至 400 KB 以内。视频支持 MP4、MOV，最多 10 MB。凭证仅供站长审核，请避开人脸、车牌和私人信息。</p>' +
    '<p class="error" role="alert" hidden></p><div class="card-actions"><button class="primary">' +
    (completion ? '提交凭证' : '提交损坏报告') + '</button>' + button('返回详情', 'back') + '</div></form>');
  bindCourtFeedback(item, '/api/repairs', completion ? '凭证已提交，等待场地方验收确认。' : '损坏报告已提交，等待站长处理。', kind);
}

function bindCourtFeedback(item, path, message, kind) {
  const form = $('dialog-body').querySelector('form');
  form.querySelector('[data-action=back]').onclick = () => details(item);
  form.onsubmit = async event => {
    event.preventDefault();
    const controls = form.querySelectorAll('button');
    const error = form.querySelector('.error');
    error.hidden = true;
    controls.forEach(control => { control.disabled = true; });
    try {
      const data = new FormData(form);
      data.set('courtId', item.id);
      if (kind) {
        data.set('kind', kind);
        if (item.repair_case) data.set('caseId', item.repair_case);
        const file = form.elements.file.files[0];
        if (!file) data.delete('file');
        else if (file.type.startsWith('image/')) data.set('file', await preparePhoto(file), 'evidence.jpg');
        else if (file.size > 10_000_000) throw new Error('短视频请控制在 10 MB 以内。');
      }
      await session();
      await api(path, { method: 'POST', body: data });
      if (form.isConnected && $('dialog').open) details(item);
      toast(message);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
}

const heightField = '<label>筐高（厘米）<input type="number" name="height" min="100" max="304" step="1" inputmode="numeric" required placeholder="例如 265"></label>';
const photoField = '<label>现场照片<input type="file" name="photo" accept="image/*" required></label>' +
  '<p class="hint">拍清对应的篮筐即可。照片会在手机或电脑上自动压缩至 400 KB 以内。请避开人脸、车牌和私人信息。</p>' +
  '<label class="consent"><input type="checkbox" name="consent" value="yes" required><span>我确认有权上传这张照片，同意审核通过后公开展示。球场信息提交后可公开查看。</span></label>';

async function startUpload() {
  try {
    await state.configRequest;
    if (state.phoneLogin && !state.account) return phoneLoginForm(entryForm);
    entryForm();
  } catch (error) {
    toast(error.message);
  }
}

function entryForm() {
  const content =
    '<label>城市或地区<input name="city" maxlength="40" required placeholder="例如 深圳市南山区"></label>' +
    '<label>球场名称<input name="name" maxlength="70" required></label>' +
    '<label>详细地址或入口<input name="address" maxlength="150" required></label>' +
    '<label>具体哪个篮筐<input name="hoop" maxlength="70" required placeholder="例如 靠入口的半场"></label>' +
    '<div class="two"><label>测量方式<select name="method"><option>估测</option><option>实测</option><option>未知</option></select></label>' + heightField + '</div>' +
    '<label>场地开放情况<select name="access"><option>未知</option><option>免费</option><option>收费</option><option>需预约</option></select></label>' +
    '<div><div class="card-actions"><button type="button" class="secondary" id="locate">使用当前位置</button>' +
    (state.amap ? '<button type="button" class="secondary" id="choose-pin">在地图上选点</button>' : '') +
    '</div><p class="hint" id="location-status" aria-live="polite">坐标可选。请在球场现场使用定位。</p></div>' +
    '<input type="hidden" name="lat"><input type="hidden" name="lng"><input type="hidden" name="coords">';
  openDialog('上传矮筐', '<form class="entry-form">' + content + photoField +
    '<label>补充说明（可选）<textarea name="notes" maxlength="280" rows="2" placeholder="例如 开放时间、进场方式"></textarea></label>' +
    '<p class="hint">点位提交后，可以在「我的积分」补传卷尺实测视频。每个篮筐首次核实通过后，原上传者获得 10 分。</p>' +
    '<p class="error" role="alert" hidden></p><button class="primary">提交点位</button></form>');
  const form = $('dialog-body').querySelector('form');
  let locationRequest = 0;
  const locationHint = $('location-status').textContent;
  form.elements.method.onchange = () => {
    const unknown = form.elements.method.value === '未知';
    form.elements.height.disabled = unknown;
    form.elements.height.required = !unknown;
  };
  const setPin = (lat, lng, coords) => {
    form.elements.lat.value = lat.toFixed(6);
    form.elements.lng.value = lng.toFixed(6);
    form.elements.coords.value = coords;
    $('location-status').textContent = (coords === 'gcj02' ? '地图选点已记录。' : '当前位置已记录。') +
      ' 纬度 ' + form.elements.lat.value + '，经度 ' + form.elements.lng.value + '。';
  };
  $('locate').onclick = () => {
    if (!navigator.geolocation) return toast('浏览器暂不支持定位。');
    const request = ++locationRequest;
    $('location-status').textContent = '正在定位…';
    navigator.geolocation.getCurrentPosition(position => {
      if (!form.isConnected || request !== locationRequest) return;
      setPin(position.coords.latitude, position.coords.longitude, 'wgs84');
    }, () => {
      if (form.isConnected && request === locationRequest) $('location-status').textContent = '定位失败，可以继续填写地址。';
    }, { enableHighAccuracy: true, timeout: 9000 });
  };
  if ($('choose-pin')) $('choose-pin').onclick = () => {
    locationRequest += 1;
    if ($('location-status').textContent === '正在定位…') $('location-status').textContent = locationHint;
    const previous = form.elements.coords.value === 'gcj02'
      ? [Number(form.elements.lng.value), Number(form.elements.lat.value)] : null;
    startPick(point => {
      if (!form.isConnected) return;
      if (point) setPin(point.lat, point.lng, 'gcj02');
      $('dialog').showModal();
      $('choose-pin').focus({ preventScroll: true });
    }, previous);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('button.primary');
    const warning = form.querySelector('.error');
    warning.hidden = true;
    submit.disabled = true;
    submit.textContent = '正在压缩照片…';
    try {
      const data = new FormData(form);
      const file = await preparePhoto(form.elements.photo.files[0]);
      data.set('photo', file, 'court.jpg');
      submit.textContent = '正在上传…';
      await session();
      const { id } = await api('/api/courts', { method: 'POST', body: data });
      if (form.isConnected && $('dialog').open) {
        openDialog('点位已提交', '<p>你可以自己上传卷尺测量视频。站长审核通过后，系统会发放 10 分。</p>' +
          '<p class="hint">也可以稍后进入「我的积分」补传。</p><div class="card-actions">' +
          button('提交测量视频', 'measure', 'primary') + button('稍后再传', 'later') + '</div>');
        const body = $('dialog-body');
        body.querySelector('[data-action=measure]').onclick = () =>
          measurementForm({ id, name: data.get('name'), hoop: data.get('hoop') });
        body.querySelector('[data-action=later]').onclick = () => $('dialog').close();
      } else {
        toast('点位已提交。可在「我的积分」补传测量视频。');
      }
      await refresh();
    } catch (error) {
      if (error.accountRequired && form.isConnected) return continueAfterPhoneLogin(form);
      warning.textContent = error.message;
      warning.hidden = false;
    } finally {
      submit.disabled = false;
      submit.textContent = '提交点位';
    }
  };
}

function measurementForm(item) {
  openDialog('提交测量视频', '<form class="entry-form"><p class="hint">' + escape(item.name) + ' · ' + escape(item.hoop) +
    '</p>' + (item.review_note ? '<p class="detail-safety"><strong>补拍原因</strong> ' + escape(item.review_note) + '</p>' : '') +
    '<p>拍清同一个篮筐和卷尺，从篮筐正下方的地面量到篮圈上沿。用一段连续视频拍清测量的起点、终点和读数。</p>' +
    '<p class="hint">保持安全距离，严禁抓框、攀爬篮架或踩不稳的物品。无法安全测量时，可以稍后再传。</p>' +
    heightField + '<label>卷尺测量视频<input name="video" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" required></label>' +
    '<p class="hint">支持 MP4、MOV，最多 20 MB。视频仅供站长审核，请避开人脸、车牌和私人信息。</p>' +
    '<p class="error" role="alert" hidden></p><button class="primary">提交审核</button></form>');
  const form = $('dialog-body').querySelector('form');
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('button');
    const warning = form.querySelector('.error');
    warning.hidden = true;
    submit.disabled = true;
    submit.textContent = '正在上传视频…';
    try {
      const file = form.elements.video.files[0];
      if (!file || file.size > 20_000_000) throw new Error('请选择 20 MB 以内的短视频。');
      const type = /\.mov$/i.test(file.name) ? 'video/quicktime' : /\.mp4$/i.test(file.name) ? 'video/mp4' : file.type;
      const data = new FormData();
      data.set('video', file.slice(0, file.size, type), file.name);
      data.set('courtId', item.id);
      data.set('height', form.elements.height.value);
      await session();
      await api('/api/checks', { method: 'POST', body: data });
      if (form.isConnected) $('dialog').close();
      toast('测量视频已提交，等待站长审核。');
      await refresh();
    } catch (error) {
      if (error.accountRequired && form.isConnected) return continueAfterPhoneLogin(form);
      warning.textContent = error.message;
      warning.hidden = false;
    } finally {
      submit.disabled = false;
      submit.textContent = '提交审核';
    }
  };
}

async function preparePhoto(file) {
  if (!file || file.size > 25_000_000) throw new Error('请选择 25 MB 以内的现场照片。');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    for (const [longEdge, quality] of [[1280, .76], [1280, .62], [1024, .62], [800, .56]]) {
      const factor = Math.min(1, longEdge / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob?.type === 'image/jpeg' && blob.size <= 400_000) return blob;
    }
  } catch {
    throw new Error('手机未能读取这张照片，请换成 JPG 或 PNG 再试。');
  } finally {
    URL.revokeObjectURL(url);
  }
  throw new Error('照片压缩失败，请换一张较小的照片。');
}

let sessionRequest;
function session() {
  sessionRequest ??= api('/api/session', { method: 'POST' }).catch(error => {
    sessionRequest = null;
    throw error;
  });
  return sessionRequest;
}

function phoneLoginForm(onLogin = showMine) {
  openDialog('手机号登录', '<form class="entry-form"><label>中国大陆手机号' +
    '<input name="phone" inputmode="tel" autocomplete="tel" required maxlength="24" placeholder="输入手机号"></label>' +
    '<label class="consent"><input name="consent" type="checkbox" value="yes" required><span>我同意使用手机号发送登录验证码、识别账号和找回贡献积分。发送时会将手机号提供给短信服务商，公开页面显示扣友编号。</span></label>' +
    '<button type="button" class="secondary" data-action="send">发送验证码</button>' +
    '<label>六位验证码<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>' +
    '<p class="hint" role="status"></p><p class="error" role="alert" hidden></p><button class="primary" disabled>登录</button></form>');
  const form = $('dialog-body').querySelector('form');
  const send = form.querySelector('[data-action=send]');
  const submit = form.querySelector('.primary');
  const feedback = form.querySelector('[role=status]');
  const error = form.querySelector('.error');
  let challenge;
  let sentPhone;
  form.elements.phone.oninput = () => { challenge = null; submit.disabled = true; feedback.textContent = ''; };
  send.onclick = async () => {
    if (!form.elements.phone.reportValidity() || !form.elements.consent.reportValidity()) return;
    error.hidden = true;
    send.disabled = true;
    sentPhone = form.elements.phone.value;
    const data = new FormData();
    data.set('phone', sentPhone);
    data.set('consent', 'yes');
    try {
      const result = await api('/api/phone/send', { method: 'POST', body: data });
      if (form.elements.phone.value === sentPhone) {
        challenge = result.challenge;
        submit.disabled = false;
        feedback.textContent = '验证码已发送，5 分钟内有效。';
        form.elements.code.focus();
      }
      setTimeout(() => { send.disabled = false; }, 60_000);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
      send.disabled = false;
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!challenge || form.elements.phone.value !== sentPhone) return;
    error.hidden = true;
    submit.disabled = true;
    const data = new FormData();
    data.set('phone', sentPhone);
    data.set('challenge', challenge);
    data.set('code', form.elements.code.value);
    try {
      const result = await api('/api/phone/verify', { method: 'POST', body: data });
      accountDisplay({ phoneLogin: true, account: result.account });
      toast('已登录 ' + result.account.label + '。');
      if (form.isConnected && $('dialog').open) onLogin();
      await refresh();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
      submit.disabled = false;
    }
  };
}

function continueAfterPhoneLogin(form) {
  const title = $('dialog-title').textContent;
  phoneLoginForm(() => {
    $('dialog-title').textContent = title;
    $('dialog-body').replaceChildren(form);
  });
}

function awardDate(value) {
  return value ? chinaTime.format(new Date(value.replace(' ', 'T') + 'Z')) : '旧记录';
}

function showLeaderboard() {
  openDialog('积分排行榜', '<p class="hint">公开上榜的扣友按审核积分排前十，同分并列。榜单每 15 秒刷新。</p>' +
    '<div id="ranking-results"><p>加载中…</p></div>' +
    '<div class="card-actions"><button type="button" class="secondary" id="ranking-mine">我的积分与上榜设置</button></div>');
  $('ranking-mine').onclick = showMine;
  const results = $('ranking-results');
  const dialog = $('dialog');
  let timer;
  dialog.addEventListener('close', () => clearTimeout(timer), { once: true });
  async function update() {
    if (!results.isConnected || !dialog.open) return;
    try {
      const { entries } = await api('/api/leaderboard');
      if (!results.isConnected || !dialog.open) return;
      results.innerHTML = entries.length
        ? '<table class="ranking-table"><thead><tr><th scope="col">名次</th><th scope="col">扣友</th><th scope="col">积分</th></tr></thead><tbody>' +
          entries.map(row => '<tr><td>' + row.place + '</td><td>' + escape(row.name) + '</td><td>' + row.points + '</td></tr>').join('') +
          '</tbody></table>'
        : '<p>暂时无人上榜。登录手机号账号、在「我的积分」开启公开上榜，并获得积分后即可参与。</p>';
    } catch (error) {
      results.textContent = error.message;
    }
    if (results.isConnected && dialog.open) timer = setTimeout(update, 15000);
  }
  update();
}

async function showMine() {
  openDialog('我的积分', '<p>加载中…</p>');
  try {
    const mine = await api('/api/me');
    accountDisplay(mine);
    const body = $('dialog-body');
    if (mine.phoneLogin && !mine.account) {
      body.innerHTML = '<p>' + (mine.legacyClaimAvailable ? '此浏览器还有旧点位或积分。登录后可以认领。' :
        '用手机号登录后，可查看你的点位和积分。') + '</p>' + button('手机号登录', 'login', 'primary');
      body.querySelector('[data-action=login]').onclick = () => phoneLoginForm();
      return;
    }
    const uploads = mine.courts.map(item => '<li data-id="' + escape(item.id) + '">' +
      escape(item.name) + ' · ' + escape(item.hoop) + ' · ' +
      (item.repair_case ? '暂停使用' : escape(statusNames[item.status])) +
      (item.status === 'verified' ? '<p class="hint">+10 分 · ' + escape(awardDate(item.awarded_at)) + '</p>' : '') +
      (item.measurement === 'rejected' ? '<p class="hint">补拍原因 ' + escape(item.review_note) + '</p>' : '') +
      '<div class="card-actions">' + measurementAction(item) + '</div></li>');
    const history = mine.checks.map(item => '<li>' + escape(item.name) + ' · ' + escape(item.hoop) + ' · ' +
      escape(statusNames[item.status]) + '</li>');
    body.innerHTML = (mine.account ? '<p>' + escape(mine.account.label) + '</p>' : '') +
      '<p class="score">' + mine.points + ' 分</p>' +
      '<p class="hint">本人提交卷尺测量视频，审核通过后得 10 分。积分用于记录贡献，现金与装备奖励方案待定。</p>' +
      (mine.account ? '<p class="hint">换设备后，用同一个手机号登录即可找回记录。</p>' :
        '<p class="hint">这台设备的当前浏览器保存参与身份。清除浏览器数据会失去该身份。</p>') +
      (mine.account ? '<h3>积分排行榜</h3>' + (mine.account.phoneTail
        ? '<p class="hint">公开上榜后会展示手机号后四位、排名和积分。同尾号会附加扣友编号。你可以随时退出榜单。</p>' +
          '<div class="card-actions">' + button(mine.account.leaderboardVisible ? '退出公开榜单' : '以尾号 ' + escape(mine.account.phoneTail) + ' 公开上榜', 'ranking') + '</div>'
        : '<p class="hint">重新验证手机号后，可以选择是否用尾号公开上榜。</p>') : '') +
      (mine.legacyClaimAvailable ? '<div class="card-actions">' + button('认领此浏览器的旧记录', 'claim', 'primary') + '</div>' : '') +
      '<h3>我的上传</h3>' + (uploads.length ? '<ul class="my-uploads">' + uploads.join('') + '</ul>' : '<p class="hint">还没有上传。</p>') +
      (history.length ? '<h3>旧版核实记录</h3><ul>' + history.join('') + '</ul>' : '') +
      (mine.account ? '<div class="card-actions">' + button('退出手机号账号', 'logout') + '</div>' : '');
    body.querySelector('[data-action=ranking]')?.addEventListener('click', async event => {
      const toggle = event.currentTarget;
      toggle.disabled = true;
      try {
        await api('/api/leaderboard/visibility', {
          method: 'POST', body: new URLSearchParams({ visible: mine.account.leaderboardVisible ? 'no' : 'yes' }),
        });
        await showMine();
      } catch (error) {
        toast(error.message);
        toggle.disabled = false;
      }
    });
    body.querySelector('[data-action=claim]')?.addEventListener('click', async () => {
      if (!confirm('将此浏览器的旧点位、核实记录和积分绑定到 ' + mine.account.label + '？')) return;
      try {
        await api('/api/phone/claim', { method: 'POST', body: new URLSearchParams({ consent: 'yes' }) });
        toast('旧点位和积分已绑定。');
        await showMine();
        await refresh();
      } catch (error) { toast(error.message); }
    });
    body.querySelector('[data-action=logout]')?.addEventListener('click', async () => {
      try {
        await api('/api/phone/logout', { method: 'POST' });
        accountDisplay({ phoneLogin: mine.phoneLogin, account: null });
        await showMine();
        await refresh();
      } catch (error) { toast(error.message); }
    });
    body.querySelectorAll('[data-action=measure]').forEach(control => {
      const item = mine.courts.find(row => row.id === control.closest('[data-id]').dataset.id);
      control.onclick = () => measurementForm(item);
    });
  } catch (error) { $('dialog-body').textContent = error.message; }
}

function startPick(done, previous) {
  state.picking = { done, point: null, marker: null };
  $('dialog').close();
  $('pick').hidden = false;
  $('pick-confirm').disabled = true;
  $('pick-status').textContent = '缩放到球场附近，点击地图放置图钉。';
  if (previous) {
    previewPick(previous[0], previous[1]);
    state.amap.setCenter(previous);
  }
  $('map-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('pick-cancel').focus({ preventScroll: true });
}

function previewPick(lng, lat) {
  const picking = state.picking;
  if (!picking || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
  if (lat < 3 || lat > 54 || lng < 73 || lng > 136) {
    $('pick-status').textContent = '请在支持的地图范围内选点。';
    return;
  }
  const position = [lng, lat];
  if (picking.marker) {
    picking.marker.setPosition(position);
  } else {
    const content = document.createElement('span');
    content.className = 'draft-map-pin';
    picking.marker = new AMap.Marker({
      position, content, anchor: 'bottom-center', title: '待确认的篮筐位置', zIndex: 200,
    });
    state.amap.add(picking.marker);
  }
  picking.point = { lng, lat };
  $('pick-status').textContent = '图钉已放置。可再次点击调整，选好后确认。';
  $('pick-confirm').disabled = false;
}

function clearPick() {
  const picking = state.picking;
  state.picking = null;
  if (picking.marker) state.amap.remove(picking.marker);
  $('pick').hidden = true;
  return picking;
}

function finishPick(confirmed) {
  if (!state.picking || (confirmed && !state.picking.point)) return;
  const picking = clearPick();
  picking.done(confirmed ? picking.point : null);
}

async function updateMarkers() {
  if (!state.amap) return;
  const version = (state.markerVersion || 0) + 1;
  state.markerVersion = version;
  const rows = state.items.filter(item => !item.repair_case && item.lat != null && item.lng != null);
  const withGps = rows.filter(item => item.coords === 'wgs84');
  const converted = withGps.length ? await new Promise(resolve => {
    const timer = setTimeout(() => resolve([]), 4500);
    AMap.convertFrom(withGps.map(item => [item.lng, item.lat]), 'gps', (status, result) => {
      clearTimeout(timer);
      resolve(status === 'complete' ? result.locations : []);
    });
  }) : [];
  if (version !== state.markerVersion) return;
  if (state.markers.length) state.amap.remove(state.markers);
  const gps = new Map(withGps.map((item, index) => [item.id, converted[index]]));
  state.markers = rows.flatMap(item => {
    const position = item.coords === 'wgs84' ? gps.get(item.id) : [item.lng, item.lat];
    if (!position) return [];
    const marker = new AMap.Marker({ position, title: item.name });
    marker.on('click', () => {
      if (!state.picking) return details(item);
      const point = marker.getPosition();
      previewPick(point.getLng(), point.getLat());
    });
    return [marker];
  });
  if (state.markers.length) {
    state.amap.add(state.markers);
    if (!state.picking) state.amap.setFitView(state.markers, false, [40, 40, 40, 40], 15);
  }
}

async function initMap(config) {
  const status = $('map-status');
  if (!config.amapKey) {
    status.textContent = '底图接入前，可以按城市查找球场，并在高德查看地址。';
    status.hidden = false;
    return;
  }
  window._AMapSecurityConfig = { serviceHost: location.origin + '/_AMapService' };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error()), 8000);
      const script = document.createElement('script');
      script.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(config.amapKey);
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = () => { clearTimeout(timer); reject(new Error()); };
      document.head.append(script);
    });
    $('map-panel').hidden = false;
    state.amap = new AMap.Map('map', { zoom: 4, center: [104, 35] });
    state.amap.on('click', event => {
      if (state.picking && event.lnglat) previewPick(event.lnglat.getLng(), event.lnglat.getLat());
    });
    $('pick-cancel').onclick = () => finishPick(false);
    $('pick-confirm').onclick = () => finishPick(true);
    await updateMarkers();
  } catch {
    $('map-panel').hidden = true;
    status.textContent = '底图暂时无法加载。你仍可以查看球场列表。';
    status.hidden = false;
  }
}

function reviewCard(item) {
  const verify = item.repair_case || item.suggested_duplicate
    ? '<button type="button" class="primary" disabled>核实成功</button>'
    : button('核实成功', 'confirmCourt', 'primary');
  return '<article class="card" data-id="' + escape(item.id) + '"><h3>' + escape(item.name) + '</h3><p>' +
    escape(item.city) + ' · ' + escape(item.hoop) + '</p><p>' + (item.height ? item.height + ' cm' : '筐高未知') +
    (item.method ? ' · ' + escape(item.method) : '') + '</p>' + (item.address ? '<p>' + escape(item.address) + '</p>' : '') +
    (item.notes ? '<p>' + escape(item.notes) + '</p>' : '') +
    '<p class="hint">上传者 ' + escape(item.uploader) + '</p>' +
    '<span id="review-' + escape(item.id) + '"></span>' + photos(item) +
    '<p class="hint">' + (item.repair_case ? '点位暂停使用。恢复推荐后可核实。' :
      item.suggested_duplicate ? '同地址、同篮筐位置已有核实记录。' :
      item.measurement_id ? '可查看上传者提交的测量视频。' : '可以录入已核实的实测高度和依据。') + '</p>' +
    '<div class="card-actions">' + verify + button('标记重复', 'duplicateCourt') +
    button('下架点位', 'hideCourt', 'danger') + '</div></article>';
}

function measurementVideo(filename) {
  const video = '/map/media/' + encodeURIComponent(filename);
  return '<video class="measurement-video" controls playsinline preload="none" aria-label="卷尺测量视频" src="' + video +
    '?play=1"></video><p><a href="' + video + '" download>下载测量视频</a></p>';
}

function measurementReviewCard(item) {
  return '<article class="card" data-id="' + escape(item.id) + '"><h3>' + escape(item.name) + '</h3><p>' +
    escape(item.city) + ' · ' + escape(item.hoop) + '</p><p>提交的实测筐高 <strong>' + item.height + ' cm</strong></p>' +
    measurementVideo(item.video) + '<p><a href="#review-' + escape(item.court_id) +
    '">查看原上传</a></p><div class="card-actions">' + button('通过并发放 10 分', 'approveMeasurement', 'primary') +
    button('请上传者补拍', 'rejectMeasurement', 'danger') + '</div></article>';
}

function repairReviewCard(item, paused = false) {
  const isCompletion = item.kind === 'repair';
  let evidence = '<p class="hint">未附照片或视频。</p>';
  if (item.evidence) {
    const url = '/map/media/' + encodeURIComponent(item.evidence);
    evidence = /\.(mp4|mov)$/.test(item.evidence) ?
      '<p><a href="' + url + '" download>下载现场视频</a></p>' :
      '<img class="photo" loading="lazy" alt="维修现场凭证" src="' + url + '">';
  }
  return '<article class="card" data-id="' + escape(item.id) + '"><h3>' +
    (paused ? '暂停使用' : isCompletion ? '完工凭证' : '损坏报告') +
    ' · ' + escape(item.name) + '</h3><p>' + escape(item.city) + ' · ' + escape(item.hoop) +
    '</p><p class="muted">' + escape(item.address) + '</p><p>' + escape(item.notes) + '</p>' + evidence +
    (paused ? '<p class="hint">等待完工凭证和场地方现场验收。</p>' :
      '<div class="card-actions">' + (isCompletion ? button('登记验收并恢复', 'acceptRepair', 'primary') :
        button('标记暂停使用', 'acceptDamage', 'danger')) + button('关闭此报告', 'dismissRepair') + '</div>') +
    '</article>';
}

async function admin(config) {
  $('nav').hidden = true;
  const main = $('main');
  const switchAccount = '<form action="/map/admin-logout" method="post"><button class="secondary">退出点位审核</button></form>';
  if (!config.admin) {
    main.innerHTML = '<h1>审核后台</h1><p>使用教练访问码登录点位审核。</p><div class="card-actions">' +
      '<a class="primary" href="/map/admin-login">登录审核后台</a><a class="secondary" href="/manage">网站管理</a></div>';
    return;
  }
  main.innerHTML = '<div class="section-top"><h2>审核后台</h2>' + switchAccount +
    '</div><p class="muted">核实篮筐和实测筐高后，点击「核实成功」。系统会公开实测筐高，并给上传者发放 10 分。</p><div id="review">加载中…</div>';
  let pendingCourts = new Map();
  async function load() {
    try {
      const queue = await api('/api/review');
      pendingCourts = new Map(queue.courts.map(item => [item.id, item]));
      $('review').innerHTML = '<h3>待核实点位（' + queue.courts.length + '）</h3><div class="review-grid">' +
        (queue.courts.map(reviewCard).join('') || '<p>暂无待核实点位。</p>') +
        '</div><h3>待审核的测量视频（' + queue.measurements.length + '）</h3><div class="review-grid">' +
        (queue.measurements.map(measurementReviewCard).join('') || '<p>暂无待审核视频。</p>') +
        '</div><h3>待处理的报修与凭证（' + queue.repairs.length + '）</h3><div class="review-grid">' +
        (queue.repairs.map(item => repairReviewCard(item)).join('') || '<p>暂无待处理报告。</p>') +
        '</div><h3>暂停使用的篮筐（' + queue.paused.length + '）</h3><div class="review-grid">' +
        (queue.paused.map(item => repairReviewCard(item, true)).join('') || '<p>暂无暂停使用的篮筐。</p>') +
        '</div><h3>近期发分记录</h3>' + (queue.awards.length ? '<ul class="award-list">' + queue.awards.map(item =>
          '<li><strong>' + escape(item.uploader) + ' · +10 分</strong><br>' +
          escape(item.city) + ' · ' + escape(item.name) + ' · ' + escape(item.hoop) +
          '<br><span class="hint">' + escape(awardDate(item.awarded_at)) + '</span></li>').join('') + '</ul>' : '<p>暂无发分记录。</p>');
    } catch (error) { $('review').textContent = error.message; }
  }
  async function saveReview(id, action, details = {}) {
    const result = await api('/api/review', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action, ...details }),
    });
    toast(result.awardedPoints ? '核实成功，已给上传者发放 ' + result.awardedPoints + ' 分。' : '审核结果已保存。');
    await load();
  }
  function bindReviewForm(save) {
    const form = $('dialog-body').querySelector('form');
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = form.querySelector('button');
      const warning = form.querySelector('.error');
      warning.hidden = true;
      submit.disabled = true;
      try {
        await save(form);
        if (form.isConnected) $('dialog').close();
      } catch (error) {
        warning.textContent = error.message;
        warning.hidden = false;
        submit.disabled = false;
      }
    };
  }
  $('review').onclick = async event => {
    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) return;
    const { id } = actionButton.closest('[data-id]').dataset;
    const { action } = actionButton.dataset;
    if (action === 'confirmCourt') {
      const court = pendingCourts.get(id);
      if (!court || court.repair_case || court.suggested_duplicate) return;
      const hasVideo = Boolean(court.measurement_id);
      const evidence = hasVideo
        ? '<p>上传者提交的实测筐高 <strong>' + escape(court.measurement_height) + ' cm</strong></p>' + measurementVideo(court.video)
        : '<p>可以录入你已核实的实测结果。请先确认是这个篮筐，并能看清卷尺读数。</p>' +
          heightField + '<label>核实依据<textarea name="acceptance" required maxlength="300" rows="3" ' +
          'placeholder="例如 已查看上传者在其他渠道提供的卷尺测量视频"></textarea></label>';
      openDialog('确认核实', '<form class="entry-form"><p class="hint">' + escape(court.name) + ' · ' + escape(court.hoop) +
        '</p>' + evidence + '<p class="error" role="alert" hidden></p><button class="primary">核实成功并发放 10 分</button></form>');
      bindReviewForm(form => hasVideo ? saveReview(court.measurement_id, 'approveMeasurement') :
        saveReview(id, 'approveCourt', { height: Number(form.elements.height.value), acceptance: form.elements.acceptance.value }));
      return;
    }
    if (action === 'duplicateCourt') {
      const court = pendingCourts.get(id);
      if (!court) return;
      openDialog('标记重复点位', '<form class="entry-form">' +
        '<p>请选择同一个篮筐已经核实的记录。这条重复提交不会发积分。</p>' +
        '<label>搜索已核实点位<input name="query" type="search" maxlength="80" value="' + escape(court.city) + '"></label>' +
        button('搜索', 'lookup') +
        '<label>已有点位<select name="duplicateOf" required><option value="">请选择</option></select></label>' +
        '<p class="hint" role="status"></p><p class="error" role="alert" hidden></p><button class="primary">确认重复</button></form>');
      bindReviewForm(form => saveReview(id, 'markDuplicate', { duplicateOf: form.elements.duplicateOf.value }));
      const form = $('dialog-body').querySelector('form');
      const feedback = form.querySelector('[role=status]');
      const lookupButton = form.querySelector('[data-action=lookup]');
      async function lookup() {
        lookupButton.disabled = true;
        feedback.textContent = '正在搜索…';
        try {
          const params = new URLSearchParams({ status: 'verified', q: form.elements.query.value });
          const found = await api('/api/courts?' + params);
          form.elements.duplicateOf.innerHTML = '<option value="">请选择</option>' + found.items.map(point =>
            '<option value="' + escape(point.id) + '">' + escape(point.name + ' · ' + point.hoop + ' · ' + point.address) + '</option>').join('');
          if (found.items.some(point => point.id === court.suggested_duplicate)) form.elements.duplicateOf.value = court.suggested_duplicate;
          feedback.textContent = found.items.length ? '' : '没有找到已核实记录，试试更短的关键词。';
        } catch (error) {
          feedback.textContent = error.message;
        } finally {
          lookupButton.disabled = false;
        }
      }
      lookupButton.onclick = lookup;
      await lookup();
      return;
    }
    if (action === 'acceptRepair' || action === 'rejectMeasurement') {
      const repair = action === 'acceptRepair';
      openDialog(repair ? '登记现场验收' : '请上传者补拍', '<form class="entry-form">' +
        (repair ? '<p>请在场地方明确确认可以恢复使用后操作。</p>' : '<p>上传者会在「我的积分」看到这条说明。</p>') +
        '<label>' + (repair ? '场地方的现场验收记录' : '补拍原因') + '<textarea name="acceptance" required maxlength="300" rows="3" ' +
        'placeholder="' + (repair ? '填写验收单位、日期及确认结果' : '例如 没拍清卷尺起点，或读数无法辨认') + '"></textarea></label>' +
        '<p class="error" role="alert" hidden></p><button class="primary">' +
        (repair ? '确认恢复推荐' : '保存补拍要求') + '</button></form>');
      bindReviewForm(form => saveReview(id, action, { acceptance: form.elements.acceptance.value }));
      return;
    }
    if (!confirm('确认' + actionButton.textContent + '？')) return;
    actionButton.disabled = true;
    try {
      await saveReview(id, action);
    } catch (error) {
      toast(error.message);
      actionButton.disabled = false;
    }
  };
  await load();
}

async function init() {
  $('close').onclick = () => $('dialog').close();
  if (location.pathname === '/map/admin') {
    await admin(await api('/api/config'));
    return;
  }
  $('submit-court').onclick = startUpload;
  $('leaderboard').onclick = showLeaderboard;
  $('mine').onclick = showMine;
  $('phone-login').onclick = () => phoneLoginForm();
  $('share').onclick = async () => {
    try {
      if (navigator.share) await navigator.share({ title: '矮筐地图', url: mapHome });
      else {
        await navigator.clipboard.writeText(mapHome);
        toast('链接已复制。');
      }
    } catch (error) {
      if (error.name !== 'AbortError') openDialog('分享矮筐地图', '<p>' + escape(mapHome) + '</p>');
    }
  };
  $('filters').onsubmit = event => { event.preventDefault(); refresh(); };
  $('filters').onchange = event => { if (event.target.matches('select')) refresh(); };
  $('more').onclick = () => refresh(true);
  $('court-list').onclick = event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'upload') return startUpload();
    if (action === 'retry') return refresh();
    const id = event.target.closest('.card')?.id.slice(6);
    const item = state.items.find(row => row.id === id);
    if (!item) return;
    if (action === 'detail') details(item);
    if (action === 'measure') measurementForm(item);
  };
  refresh();
  state.configRequest = api('/api/config').then(config => {
    accountDisplay(config);
    return config;
  });
  state.configRequest.then(initMap).catch(error => toast(error.message));
}

init().catch(error => { $('main').textContent = error.message; });
