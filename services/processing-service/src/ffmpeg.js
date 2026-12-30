const { spawn } = require('node:child_process');
const path = require('node:path');

class BadVideoError extends Error {}

// The file type is forced from our own file name and only local files may be opened,
// so a disguised upload can't make ffmpeg read something else.
const FORMATS = { '.mp4': 'mov', '.mov': 'mov', '.webm': 'matroska' };
const input = (file) => ['-protocol_whitelist', 'file', '-f', FORMATS[path.extname(file)] || 'mov', '-i', file];

function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL' });
    let out = '';
    let errors = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { errors = (errors + d).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) return resolve(out);
      const err = new Error(command + ' stopped (' + (signal || 'code ' + code) + '): ' + errors.trim());
      err.exitCode = code; // null when it was killed, for example when memory ran out
      reject(err);
    });
  });
}

async function inspect(file) {
  let info;
  try {
    info = JSON.parse(await run('ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', ...input(file)], 60000));
  } catch (err) {
    if (err.exitCode > 0) throw new BadVideoError('This file is not a readable video');
    throw err;
  }
  if (!(info.streams || []).some((s) => s.codec_type === 'video')) throw new BadVideoError('This file has no picture');
  return { durationSeconds: Math.round(Number(info.format && info.format.duration) || 0) };
}

// H.264 MP4, longest side 1280, up to 30 frames a second. Plays in every modern browser.
// "faststart" moves the index to the front, so playback begins before the download ends.
async function convert(from, to) {
  await run('ffmpeg', ['-nostdin', '-y', '-v', 'error', ...input(from),
    '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', // drops hidden details such as GPS location
    '-vf', "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-fpsmax', '30',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', to], 30 * 60 * 1000);
}

// Picks a typical frame from the first 60, which avoids most black opening frames.
async function thumbnail(from, to) {
  await run('ffmpeg', ['-nostdin', '-y', '-v', 'error', ...input(from),
    '-vf', 'thumbnail=60,scale=480:-2', '-frames:v', '1', '-update', '1', '-q:v', '4', to], 2 * 60 * 1000);
}

module.exports = { inspect, convert, thumbnail, BadVideoError };
