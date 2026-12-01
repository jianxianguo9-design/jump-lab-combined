import { execFile } from 'node:child_process';
import { mkdtemp, readFile, stat, unlink, writeFile, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const maxVideoBytes = 20 * 1024 * 1024;
const run = promisify(execFile);
const ffmpeg = process.env.JUMP_LAB_FFMPEG;
let converting = false;

function videoError(message, status) {
  return Object.assign(new Error(message), {status});
}

export async function playableMp4(bytes) {
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw videoError('请选择 MP4 视频。', 415);
  }
  if (!ffmpeg) return bytes;
  if (converting) throw videoError('正在处理另一段视频，请稍后重试。', 503);
  converting = true;
  let temp;
  try {
    temp = await mkdtemp(join(tmpdir(), 'jump-lab-video-'));
    const input = join(temp, 'input.mp4');
    const output = join(temp, 'output.mp4');
    await writeFile(input, bytes, {mode:0o600});
    await run(ffmpeg, [
      '-hide_banner','-loglevel','error','-nostdin','-xerror',
      '-protocol_whitelist','file','-max_alloc','134217728','-f','mov','-enable_drefs','0','-use_absolute_path','0','-threads','2','-i',input,'-map','0:v:0','-an','-sn','-dn',
      '-map_metadata','-1','-map_chapters','-1','-fps_mode','passthrough','-c:v','libx264',
      '-pix_fmt','yuv420p','-preset','veryfast','-crf','23','-threads','2',
      '-video_track_timescale','90000','-movflags','+faststart',output
    ], {windowsHide:true,timeout:90000,maxBuffer:256*1024});
    if ((await stat(output)).size > maxVideoBytes * 2) {
      throw videoError('转换后视频过大，请上传只包含一次测试的短视频。', 413);
    }
    return await readFile(output);
  } catch (err) {
    if (err.status) throw err;
    if (err.code === 'ENOENT') throw videoError('视频转换工具暂时不可用，请联系教练。', 503);
    throw videoError('无法转换这段视频，请上传未调速的 MP4 短片。', 415);
  } finally {
    if (temp) {
      await Promise.allSettled(['input.mp4','output.mp4'].map(name => unlink(join(temp,name))));
      await rmdir(temp).catch(() => {});
    }
    converting = false;
  }
}

export function measureDropJump(input) {
  const {firstContact, takeoff, landing, fps, boxHeight} = input ?? {};
  if (![firstContact,takeoff,landing,fps].every(value => typeof value === 'number' && Number.isFinite(value)) ||
      firstContact < 0 || takeoff <= firstContact || landing <= takeoff || fps < 15 || fps > 1000 ||
      (boxHeight !== null && (!Number.isFinite(boxHeight) || boxHeight <= 0))) return null;
  const contact = takeoff - firstContact;
  const flight = landing - takeoff;
  const height = 9.80665 * flight ** 2 / 8;
  const rsi = height / contact;
  const ratio = flight / contact;
  if (![height,rsi,ratio].every(Number.isFinite) ||
      contact < .5 / fps || flight < .5 / fps) return null;
  return {firstContact,takeoff,landing,fps,boxHeight,contact,flight,height,rsi,ratio};
}
