const { setTimeout: sleep } = require('node:timers/promises');
const { NotReadyError } = require('./jobs');

const MAX_ATTEMPTS = 5;
const HIDE_SECONDS = 120;

// Takes one job at a time. More videos waiting means more copies of this service, not more work per copy.
function createWorker({ queue, handler, idleMs = 5000, keepAliveMs = 45000 }) {
  let running = false;
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const counts = { done: 0, retried: 0, setAside: 0 };

  // Returns false when the queue was empty.
  async function runOnce() {
    const message = await queue.receive(HIDE_SECONDS);
    if (!message) return false;
    if (!message.job || message.attempts > MAX_ATTEMPTS) {
      if (message.job) await handler.giveUp(message.job);
      await message.setAside();
      counts.setAside += 1;
      return true;
    }

    // Long videos take minutes, so keep the message hidden from other copies while we work.
    let extending = Promise.resolve();
    const keepAlive = setInterval(() => {
      extending = extending.then(() => message.hideFor(HIDE_SECONDS)).catch((err) => console.error('Could not extend job', err.message));
    }, keepAliveMs);
    let failure = null;
    try {
      await handler.run(message.job);
    } catch (err) {
      failure = err;
    }
    clearInterval(keepAlive);
    await extending;

    if (!failure) {
      await message.done();
      counts.done += 1;
      console.log('Job done', message.job.videoId, message.job.step || 'convert');
    } else {
      counts.retried += 1;
      console.error('Job failed, attempt ' + message.attempts, message.job.videoId, failure.message);
      await message.hideFor(failure instanceof NotReadyError ? 5 : 30 * message.attempts); // wait longer each time
    }
    return true;
  }

  async function loop() {
    while (running) {
      try {
        if (!(await runOnce()) && running) await sleep(idleMs);
      } catch (err) {
        console.error('Queue problem', err.message); // for example the network is down: keep trying
        await sleep(idleMs);
      }
    }
    finish();
  }

  return {
    finished,
    runOnce,
    start() { running = true; loop(); },
    stop() { running = false; },
    stats: () => ({ running, ...counts }),
  };
}

module.exports = { createWorker };
