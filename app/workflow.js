let coachCode = '';
let studentCode = '';
let roster = [];
let currentId = '';
const show = (id, value) => { el(id).textContent = value; };
const formatTime = value => new Date(value).toLocaleString('zh-CN');
const feedbackText = rows => rows.map(row=>formatTime(row.created)+' · '+row.message).join('\n');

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
const assessmentVideo = assessmentForm.elements.assessmentVideo;
const assessmentVideoConsent = assessmentForm.elements.assessmentVideoConsent;
function updateAssessmentVideo(allowed) {
  assessmentVideo.disabled = !allowed;
  assessmentVideoConsent.disabled = !allowed || !assessmentVideo.files.length;
  assessmentVideoConsent.required = !assessmentVideoConsent.disabled;
  show('assessment-rsi-hint',allowed
    ? '也可以先提交评估，之后用查询码补传。'
    : '确认没有疼痛或影响训练的伤病史后，可选择视频。');
}
assessmentVideo.addEventListener('change',()=>{
  assessmentVideoConsent.checked=false;
  updateScreenAvailability();
});
function updateScreenAvailability() {
  const allowed = canScreen(Object.fromEntries(new FormData(assessmentForm)));
  updateAssessmentVideo(allowed);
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
  const video = assessmentVideo.disabled ? null : assessmentVideo.files[0];
  if (video && !validDropJumpFile(video)) {
    show('registration-result','请选择一段不超过 20 MB 的 MP4，或清除文件后先提交评估。');
    assessmentVideo.focus();
    return;
  }
  const {studentName,dataConsent,healthConsent,assessmentVideo:ignoredVideo,assessmentVideoConsent:ignoredConsent,...record} =
    Object.fromEntries(new FormData(assessmentForm));
  action(submitAssessment, 'registration-result', async () => {
    back.disabled = true;
    try {
      const {code} = await api('/api/register', {
        method: 'POST',
        data: {name: studentName, assessment: record, dataConsent: dataConsent === 'on', healthConsent: healthConsent === 'on'}
      });
      studentCode = code;
      el('student-access').elements.code.value = code;
      el('receipt-code').value = code;
      recordAssessment(assessmentForm);
      show('registration-result', '');
      el('registration-receipt').hidden = false;
      assessmentForm.hidden = true;
      el('receipt-heading').focus();
      if (video) {
        show('assessment-upload-status','报名已提交，正在处理跳深视频。');
        try {
          await uploadDropJump(video,code);
          show('assessment-upload-status','跳深视频已上传，等待教练反馈。');
          if (studentCode === code && !el('student-rsi-upload').hidden) showStudent().catch(()=>{});
        } catch (error) {
          show('assessment-upload-status','报名已提交。'+error.message+' 你可以用查询码到「我的计划」补传。');
        }
      }
    } finally {
      back.disabled = false;
    }
  });
});
el('copy-code').onclick = async () => {
  const code = el('receipt-code');
  try {
    await navigator.clipboard.writeText(code.value);
    show('copy-status', '查询码已复制。');
  } catch {
    code.focus();
    code.select();
    show('copy-status', '查询码已选中，你可以复制。');
  }
};
el('open-student-plan').onclick = () => {
  const form = el('student-access');
  form.requestSubmit(form.querySelector('button'));
};

function validDropJumpFile(file) {
  return file && /\.mp4$/i.test(file.name) && file.size > 0 && file.size <= 20 * 1024 * 1024;
}
async function uploadDropJump(file, code) {
  const response = await fetch('/api/student/drop-jump',{
    method:'PUT',
    headers:{Authorization:'Bearer '+code,'Content-Type':'video/mp4','X-Video-Consent':'yes'},
    body:file
  });
  if (!response.ok) {
    const result = await response.json().catch(()=>({}));
    throw new Error(result.error || (response.status === 413 ? '视频过大，请换短一些的 MP4。' : '视频上传失败，请重试。'));
  }
}
const studentUpload = el('student-rsi-upload');
studentUpload.onsubmit = e => {
  e.preventDefault();
  const {video} = studentUpload.elements;
  const file = video.files[0];
  if (!validDropJumpFile(file)) {
    show('student-rsi-status','请选择一段不超过 20 MB 的 MP4 视频。');
    return;
  }
  if (studentUpload.dataset.uploaded === 'yes' &&
      !confirm('这段视频会替换已有视频及其分析记录，确认上传？')) return;
  const code = studentCode;
  action(e.submitter,'student-rsi-status',async()=>{
    show('student-rsi-status','正在上传和处理视频，请稍等。');
    await uploadDropJump(file,code);
    studentUpload.reset();
    await showStudent();
  });
};

function showStudentVideo(record) {
  studentUpload.hidden = false;
  studentUpload.dataset.uploaded = record ? 'yes' : 'no';
  const feedback = record?.feedback;
  el('student-rsi-feedback').hidden = !feedback;
  show('student-rsi-status',record ? (feedback ? '教练已反馈。' : '视频已收到，等待教练反馈。') : '');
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
      const response = await fetch(route(id)+'?revision='+encodeURIComponent(active.revision),{
        headers:{Authorization:'Bearer '+coachCode}
      });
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
      const {report} = await api(route(id),{method:'PUT',code:coachCode,data:{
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
  el('student-feedback').hidden=!student.plan;
  show('student-messages',feedbackText(student.feedback));
  showStudentVideo(student.dropJump);
}
el('student-access').onsubmit=e=>{
  e.preventDefault();
  el('student-plan').hidden=true;
  el('student-feedback').hidden=true;
  show('student-messages','');
  studentUpload.hidden=true;
  el('student-rsi-feedback').hidden=true;
  studentUpload.reset();
  studentCode=e.target.elements.code.value.trim();
  action(e.submitter,'student-status',showStudent);
};
el('student-feedback').onsubmit=e=>{
  e.preventDefault();
  action(e.submitter,'student-status',async()=>{
    await api('/api/student/feedback',{method:'POST',code:studentCode,data:{message:e.target.elements.message.value}});
    e.target.reset();
    await showStudent();
    el('student-status').textContent+=' · 反馈已收到';
  });
};

function openRecord(id) {
  const record=roster.find(row=>row.id===id);
  currentId=id;
  el('coach-record').hidden=false;
  show('coach-name',record.name+' · '+record.status);
  const a=record.assessment;
  show('coach-assessment',[assess(a),'目标：'+(a.goal||'待确认'),'训练经历：'+(a.experience||'待补充'),
    '器械：'+a.equipment+' · 每周 '+a.days+' 天 '+a.weekdays,'伤病史：'+({no:'无',yes:'需复核',unknown:'待确认'})[a.history],
    '动作观察：'+(a.movement||'待补充')].join('\n'));
  show('coach-feedback',record.feedback.length?'训练反馈\n'+feedbackText(record.feedback):'');
  showCoachVideo(id,record.dropJump);
  el('coach-draft').value=record.draft || record.plan;
}
async function refreshCoach() {
  roster=await api('/api/coach/registrations',{code:coachCode});
  show('coach-status','报名 '+roster.length+' 条 · 待审核 '+roster.filter(r=>r.status==='待审核').length+' 条');
  el('coach-list').replaceChildren(...roster.map(row=>{
    const button=document.createElement('button');
    button.className='secondary';
    button.textContent=row.name+' · '+row.status+' · '+formatTime(row.created);
    button.onclick=()=>openRecord(row.id);
    return button;
  }));
  el('coach-desk').hidden=false;
  if(currentId && roster.some(row=>row.id===currentId)) openRecord(currentId);
}
if (el('coach-access')) {
el('coach-access').onsubmit=e=>{
  e.preventDefault();
  coachCode=e.target.elements.key.value.trim();
  currentId='';
  el('coach-desk').hidden=true;
  el('coach-record').hidden=true;
  action(e.submitter,'coach-status',refreshCoach);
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
  await api('/api/coach/registrations/'+currentId,{method:'PUT',code:coachCode,data:{draft:el('coach-draft').value,publish}});
  await refreshCoach();
  el('coach-status').textContent+=publish?' · 计划已交付':' · 草案已保存';
}
el('coach-save').onclick=e=>action(e.currentTarget,'coach-status',()=>savePlan(false));
el('coach-publish').onclick=e=>{
  if (confirm('确认把当前计划交付给这位学员？')) action(e.currentTarget,'coach-status',()=>savePlan(true));
};

}
