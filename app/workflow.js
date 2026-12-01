let studentCode = '';
let roster = [];
let currentId = '';
const show = (id, value) => { el(id).textContent = value; };
const formatTime = value => new Date(value).toLocaleString('zh-CN');

async function api(path, {method='GET', code='', data}={}) {
  const headers = code ? {Authorization:'Bearer '+code} : {};
  if (data) headers['Content-Type']='application/json';
  const response = await fetch(path,{method,headers,body:data?JSON.stringify(data):undefined});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
async function action(button, status, run) {
  if (button.disabled) return;
  button.disabled = true;
  try { await run(); }
  catch (err) { show(status,err.message || '操作失败，请重试。'); }
  finally { button.disabled = false; }
}

const assessmentForm = el('assessmentForm');
const assessmentSteps = Array.from(assessmentForm.querySelectorAll('.assessment-step'));
const progress = assessmentForm.querySelector('.steps');
const back = el('assessment-back');
const next = el('assessment-next');
const submitAssessment = el('assessment-submit');
let activeStep = 0;

function setAssessmentStep(index, focus = true) {
  activeStep = index;
  assessmentSteps.forEach((step, position) => {
    const current = position === index;
    step.hidden = !current;
    if (current) progress.children[position].setAttribute('aria-current', 'step');
    else progress.children[position].removeAttribute('aria-current');
  });
  back.hidden = index === 0;
  next.hidden = index === assessmentSteps.length - 1;
  submitAssessment.hidden = !next.hidden;
  show('registration-result', '');
  if (focus) assessmentSteps[index].querySelector('legend').focus();
}

function validateStep(index) {
  const elements = Array.from(assessmentSteps[index].querySelectorAll('input, select, textarea'));
  const invalid = elements.find(element => !element.validity.valid);
  if (invalid) {
    if (index !== activeStep) setAssessmentStep(index, false);
    const panel = invalid.closest('details');
    if (panel) panel.open = true;
    invalid.reportValidity();
    return false;
  }
  if (index !== 0) return true;
  const {studentName, reach, standing, running} = assessmentForm.elements;
  if (!studentName.value.trim()) {
    show('registration-result', '请填写报名姓名或称呼。');
    studentName.focus();
    return false;
  }
  if (Number(standing.value) < Number(reach.value) ||
      (running.value && Number(running.value) < Number(reach.value))) {
    show('registration-result', '起跳摸高应大于等于站立摸高，请核对数字。');
    (Number(standing.value) < Number(reach.value) ? standing : running).focus();
    return false;
  }
  return true;
}

function advanceAssessment() {
  if (validateStep(activeStep)) setAssessmentStep(activeStep + 1);
}

if (el('privacy-contact')) {
  api('/api/site').then(({contact}) => show('privacy-contact', contact))
    .catch(() => show('privacy-contact', '教练'));
}
const movementScreen = el('movement-screen');
const videoInputs = [...assessmentForm.querySelectorAll("[data-test-video]")];
const videoConsent = assessmentForm.elements.assessmentVideoConsent;
const retryVideos = el("retry-assessment-videos");
let pendingVideos = [];
let uploadToken = "";
function selectedVideos() {
  return videoInputs.filter(input => input.files.length).map(input => ({kind:input.dataset.testVideo, file:input.files[0], input}));
}
for (const input of videoInputs) input.addEventListener("change", () => {
  videoConsent.checked = false;
  videoConsent.required = selectedVideos().length > 0;
});
async function uploadAssessmentVideos() {
  const failed = [];
  retryVideos.hidden = true;
  for (const video of pendingVideos) {
    const label = video.input.closest("label").textContent.trim();
    show("assessment-upload-status", "正在上传：" + label);
    try { await uploadAssessmentVideo(video, uploadToken); }
    catch (error) { failed.push({...video, error:label + "：" + error.message}); }
  }
  pendingVideos = failed;
  retryVideos.hidden = !failed.length;
  show("assessment-upload-status", failed.length ? failed.map(video => video.error).join("；") : "所选视频已上传给教练。");
}
retryVideos.onclick = event => action(event.currentTarget, "assessment-upload-status", uploadAssessmentVideos);
function updateScreenAvailability() {
  const allowed = canScreen(Object.fromEntries(new FormData(assessmentForm)));
  movementScreen.hidden = !allowed;
  for (const input of movementScreen.querySelectorAll('input')) input.disabled = !allowed;
  show('screening-availability', allowed
    ? '选做任意一项可多获得一条训练线索，也可以直接报名。'
    : '疼痛和影响训练的伤病史都选择「没有」后，可展开动作自测。');
}
for (const key of ['pain', 'history']) {
  assessmentForm.elements[key].addEventListener('change', updateScreenAvailability);
}
updateScreenAvailability();
assessmentForm.noValidate = true;
progress.hidden = false;
setAssessmentStep(0, false);
next.onclick = advanceAssessment;
back.onclick = () => setAssessmentStep(activeStep - 1);
assessmentForm.addEventListener('submit', e => {
  e.preventDefault();
  if (activeStep < assessmentSteps.length - 1) {
    advanceAssessment();
    return;
  }
  if (!assessmentSteps.every((_, index) => validateStep(index))) return;
  const videos = selectedVideos();
  const invalid = videos.find(video => !validAssessmentVideo(video.file));
  if (invalid) {
    setAssessmentStep(1,false);
    show("registration-result","请选择原速 MP4，每段不超过 20 MB。");
    invalid.input.focus();
    return;
  }
  const {studentName,dataConsent,healthConsent,assessmentVideoConsent,...record} = Object.fromEntries(new FormData(assessmentForm));
  if (videos.some(video => video.kind === "drop-jump") && (record.pain !== "no" || record.history !== "no")) {
    setAssessmentStep(1,false);
    show("registration-result","身体状况需先让教练复核。请清除跳深视频，再继续提交其他评估。");
    return;
  }
  action(submitAssessment, 'registration-result', async () => {
    back.disabled = true;
    try {
      const registration = await api("/api/register", {
        method: "POST",
        data: {name:studentName, assessment:record, dataConsent:dataConsent==="on", healthConsent:healthConsent==="on"}
      });
      uploadToken = registration.uploadToken;
      pendingVideos = videos;
      el("receipt-code").value = registration.reference;
      recordAssessment(assessmentForm);
      show("registration-result", "");
      el("registration-receipt").hidden = false;
      assessmentForm.hidden = true;
      el("receipt-heading").focus();
      if (pendingVideos.length) await uploadAssessmentVideos();
    } finally {
      back.disabled = false;
    }
  });
});
el('copy-code').onclick = async () => {
  const code = el('receipt-code');
  try {
    await navigator.clipboard.writeText(code.value);
    show('copy-status', '报名编号已复制。');
  } catch {
    code.focus();
    code.select();
    show('copy-status', '报名编号已选中，你可以复制。');
  }
};
function validAssessmentVideo(file) {
  return file && /\.mp4$/i.test(file.name) && file.size > 0 && file.size <= 20 * 1024 * 1024;
}
async function uploadAssessmentVideo({kind,file}, code) {
  const response = await fetch("/api/assessment/video/"+kind,{
    method:'PUT',
    headers:{Authorization:'Bearer '+code,'Content-Type':'video/mp4','X-Video-Consent':'yes'},
    body:file
  });
  if (!response.ok) {
    const result = await response.json().catch(()=>({}));
    throw new Error(result.error || (response.status === 413 ? '视频过大，请换短一些的 MP4。' : '视频上传失败，请重试。'));
  }
}
function showStudentVideo(record) {
  const feedback = record?.feedback;
  el('student-rsi-feedback').hidden = !feedback;
  if (feedback) {
    show('student-rsi-metrics',[
      'RSI（跳高 ÷ 触地时间） '+feedback.rsi.toFixed(2)+' m/s',
      '触地 '+Math.round(feedback.contact*1000)+' ms · 腾空 '+Math.round(feedback.flight*1000)+' ms',
      '估算跳高 '+(feedback.height*100).toFixed(1)+' cm',
      '腾空时间 ÷ 触地时间 '+feedback.ratio.toFixed(2)+'（无单位）',
      feedback.fps+' fps'+(feedback.boxHeight ? ' · 台高 '+feedback.boxHeight+' cm' : '')
    ].join('\n'));
    show('student-rsi-note',feedback.note ? '教练建议：'+feedback.note : '');
  } else {
    show('student-rsi-metrics','');
    show('student-rsi-note','');
  }
}

function initCoachVideo() {
  const panel = el('coach-rsi');
  if (!panel) return () => {};
  const form = el('coach-rsi-form');
  const video = el('rsi-video');
  const loadVideo = el('load-rsi-video');
  const status = 'coach-rsi-status';
  let record = null;
  let owner = '';
  let url = '';
  let mediaTime = null;
  const seconds = value => value.toFixed(3) + ' 秒';
  const time = () => mediaTime ?? video.currentTime;

  function clearVideo() {
    if (url) URL.revokeObjectURL(url);
    url = '';
    mediaTime = null;
    video.removeAttribute('src');
    video.load();
    form.reset();
    form.hidden = true;
    show('rsi-position','0.000 秒');
  }
  function showVideoResult(report) {
    if (!report) {
      show('coach-rsi-result','');
      return;
    }
    const sourceNote = report.fps < 120
      ? '这段原片帧率低于 120 fps，触地时间更容易受到判帧误差影响。'
      : '以原片时间戳人工标记三个动作时刻。';
    show('coach-rsi-result',[
      '触地时间 '+Math.round(report.contact*1000)+' ms · 腾空时间 '+Math.round(report.flight*1000)+' ms',
      '估算跳高 '+(report.height*100).toFixed(1)+' cm',
      'RSI（跳高 ÷ 触地时间） '+report.rsi.toFixed(2)+' m/s',
      '腾空时间 ÷ 触地时间 '+report.ratio.toFixed(2)+'（无单位）',
      report.fps+' fps'+(report.boxHeight ? ' · 台高 '+report.boxHeight+' cm' : ''),
      sourceNote + ' 建议在同台高、同动作要求下复测。'
    ].join('\n'));
  }
  function selectRecord(studentId, nextRecord) {
    if (owner !== studentId || record?.revision !== nextRecord?.revision) clearVideo();
    owner = studentId;
    record = nextRecord;
    panel.hidden = false;
    loadVideo.hidden = !record;
    show(status,record ? '视频上传于 '+formatTime(record.created)+(record.report?.published ? ' · 已反馈' : ' · 待反馈') : '等待学员上传跳深视频。');
    showVideoResult(record?.report);
  }
  if (video.requestVideoFrameCallback) {
    const watch = (_, frame) => {
      mediaTime = frame.mediaTime;
      show('rsi-position',seconds(frame.mediaTime));
      video.requestVideoFrameCallback(watch);
    };
    video.requestVideoFrameCallback(watch);
  }
  video.addEventListener('seeking',()=>{mediaTime=null;});
  video.addEventListener('seeked',()=>show('rsi-position',seconds(time())));
  video.addEventListener('loadedmetadata',()=>{
    if (!video.videoWidth) show(status,'浏览器无法读取视频画面，请让学员上传兼容的 MP4。');
  });
  video.addEventListener('error',()=>{
    if (url) show(status,'浏览器无法播放该视频，请让学员上传兼容的 MP4。');
  });
  function route(id) { return '/api/coach/registrations/'+id+'/drop-jump'; }
  loadVideo.onclick = e => {
    if (!record) return;
    const id = owner;
    const active = record;
    action(e.currentTarget,status,async()=>{
      const response = await fetch(route(id)+"?revision="+encodeURIComponent(active.revision));
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error);
      }
      const blob = await response.blob();
      if (id !== owner || active.revision !== record?.revision) return;
      clearVideo();
      url = URL.createObjectURL(blob);
      video.src = url;
      form.hidden = false;
      if (active.report) {
        for (const field of ['firstContact','takeoff','landing','fps','boxHeight','note']) {
          form.elements[field].value=active.report[field] ?? '';
        }
      }
    });
  };
  function step(direction) {
    if (!form.elements.fps.reportValidity() || video.readyState < 2 || video.seeking) return;
    video.pause();
    video.currentTime = Math.max(0,Math.min(video.duration,time()+direction/Number(form.elements.fps.value)));
  }
  el('rsi-back').onclick = () => step(-1);
  el('rsi-next').onclick = () => step(1);
  for(const button of form.querySelectorAll('[data-jump-mark]')) {
    button.onclick = () => {
      if (!video.paused || video.seeking || !video.videoWidth || video.readyState < 2) {
        show(status,'先暂停视频并等画面停稳，再标记。');
        return;
      }
      form.elements[button.dataset.jumpMark].value = time().toFixed(4);
    };
  }
  form.onsubmit = e => {
    e.preventDefault();
    if (!record || !video.videoWidth || video.readyState < 2) {
      show(status,'请先加载能看清动作的视频。');
      return;
    }
    const data = Object.fromEntries(new FormData(form));
    const {firstContact,takeoff,landing,fps} = Object.fromEntries(
      ['firstContact','takeoff','landing','fps'].map(key=>[key,Number(data[key])])
    );
    if (landing > video.duration || firstContact >= takeoff || takeoff >= landing) {
      show(status,'三个标记必须在视频时长内，按首次触地、再次离地、再次落地排列。');
      return;
    }
    const id = owner;
    const revision = record.revision;
    const publish = e.submitter?.value === 'publish';
    action(e.submitter,status,async()=>{
      const {report} = await api(route(id),{method:'PUT',data:{
        firstContact,takeoff,landing,fps,boxHeight:data.boxHeight ? Number(data.boxHeight) : null,revision,note:data.note,publish
      }});
      if (id !== owner || revision !== record?.revision) return;
      record.report = report;
      show(status,publish ? 'RSI 已反馈给学员。' : '分析草稿已保存。');
      showVideoResult(report);
    });
  };
  return selectRecord;
}
const showCoachVideo = initCoachVideo();

async function showStudent() {
  const student=await api('/api/student',{code:studentCode});
  show('student-status',student.name+' · '+student.status);
  show('student-plan',student.plan);
  el('student-plan').hidden=!student.plan;
  showStudentVideo(student.dropJump);
}
el('student-access').onsubmit=e=>{
  e.preventDefault();
  el('student-plan').hidden=true;
  el('student-rsi-feedback').hidden=true;
  studentCode=e.target.elements.code.value.trim();
  action(e.submitter,'student-status',showStudent);
};
const videoLabels = { "arm-swing":"原地摆臂起跳", "hands-on-hips":"原地双手叉腰起跳",
  sprint:"短距离冲刺", "approach-reach":"助跑摸高" };
function showAssessmentVideos(record) {
  const player = el("coach-test-player");
  player.pause();
  player.removeAttribute("src");
  player.load();
  player.hidden = true;
  show("coach-test-status",record.videos.length ? "" : "没有其他测试视频。跳深视频在下方查看。");
  el("coach-test-videos").replaceChildren(...record.videos.map(kind => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = videoLabels[kind];
    button.onclick = () => {
      player.src = "/api/coach/registrations/" + record.id + "/video/" + kind;
      player.hidden = false;
      show("coach-test-status",videoLabels[kind]);
      player.play().catch(()=>{});
    };
    return button;
  }));
}
function openRecord(id) {
  const record=roster.find(row=>row.id===id);
  currentId=id;
  el('coach-record').hidden=false;
  show('coach-name',record.name+' · '+record.status);
  const a=record.assessment;
  show('coach-assessment',[assess(a),'目标：'+(a.goal||'待确认'),'训练经历：'+(a.experience||'待补充'),
    '器械：'+a.equipment+' · 每周 '+a.days+' 天 '+a.weekdays,'伤病史：'+({no:'无',yes:'需复核',unknown:'待确认'})[a.history],
    '动作观察：'+(a.movement||'待补充')].join('\n'));
  show("coach-payment-status","报名编号 " + record.id + " · " + (record.paidAt ? "已确认到账 " + formatTime(record.paidAt) : "未确认到账"));
  show("coach-query-code",record.queryCode ? "计划查询码 " + record.queryCode : "");
  el("coach-query-code").hidden = !record.queryCode;
  el("coach-confirm-payment").hidden = !!record.paidAt;
  const pendingPayment = record.intakeVersion === 1 && !record.paidAt;
  for (const id of ["coach-draft","coach-generate","coach-save","coach-publish"]) el(id).disabled = pendingPayment;
  showAssessmentVideos(record);
  showCoachVideo(id,record.dropJump);
  el('coach-draft').value=record.draft || record.plan;
}
async function refreshCoach() {
  roster=await api('/api/coach/registrations');
  show('coach-status','报名 '+roster.length+' 条 · 已确认到账 '+roster.filter(row=>row.paidAt).length+' 条');
  el('coach-list').replaceChildren(...roster.map(row=>{
    const button=document.createElement('button');
    button.className='secondary';
    button.textContent=row.name+' · '+(row.paidAt?'已付款 · ':'待核对到账 · ')+row.status+' · '+formatTime(row.created);
    button.onclick=()=>openRecord(row.id);
    return button;
  }));
  el('coach-desk').hidden=false;
  if(currentId && roster.some(row=>row.id===currentId)) openRecord(currentId);
}
if (el('coach-access')) {
refreshCoach().then(() => { el("coach-access").hidden = true; }).catch(error => {
  const state = new URLSearchParams(location.search).get("login");
  if (state === "denied") show("coach-status","Google 登录未通过，请使用授权账号重新登录。");
  else if (state === "failed") show("coach-status","暂时无法连接 Google，请稍后重试。");
  else api("/api/site").then(site => {
    if (!site.coachLogin) show("coach-status","等站点完成 Google 登录配置后，才能进入教练后台。");
  }).catch(()=>show("coach-status",error.message));
});
el("coach-test-player").onerror = () => show("coach-test-status","视频无法加载。请确认教练登录仍然有效。");
el("coach-confirm-payment").onclick = event => {
  if (!confirm("已核对这笔款实际到账，确认生成此学员的计划查询码？")) return;
  action(event.currentTarget,"coach-status",async () => {
    await api("/api/coach/registrations/"+currentId+"/payment",{method:"POST",data:{confirmed:true}});
    await refreshCoach();
  });
};
el('coach-refresh').onclick=e=>action(e.currentTarget,'coach-status',refreshCoach);
el('coach-generate').onclick=()=>{
  if(el('coach-draft').value && !confirm('用报名数据重新生成草案？这会替换编辑框内容。')) return;
  const previousAssessment=assessment;
  const previousDraft=el('plan').value;
  try {
    assessment=roster.find(row=>row.id===currentId).assessment;
    el('plan').value='';
    el('draft').onclick();
    if(el('plan').value) el('coach-draft').value=el('plan').value;
    show('coach-status',el('planStatus').textContent);
  } finally {
    assessment=previousAssessment;
    el('plan').value=previousDraft;
  }
};
async function savePlan(publish) {
  await api('/api/coach/registrations/'+currentId,{method:'PUT',data:{draft:el('coach-draft').value,publish}});
  await refreshCoach();
  el('coach-status').textContent+=publish?' · 计划已交付':' · 草案已保存';
}
el('coach-save').onclick=e=>action(e.currentTarget,'coach-status',()=>savePlan(false));
el('coach-publish').onclick=e=>{
  if (confirm('确认把当前计划交付给这位学员？')) action(e.currentTarget,'coach-status',()=>savePlan(true));
};

}
