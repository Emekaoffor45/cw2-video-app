const { QueueServiceClient } = require('@azure/storage-queue');

const encode = (value) => Buffer.from(value).toString('base64');

function readJob(messageText) {
  try {
    const job = JSON.parse(Buffer.from(messageText, 'base64').toString('utf8'));
    return job && typeof job.videoId === 'string' ? job : null;
  } catch {
    return null;
  }
}

// A taken message is hidden from other copies of this service, not deleted.
// If this copy crashes, the message shows up again and another copy picks it up.
function createAzureQueue(connectionString) {
  const service = QueueServiceClient.fromConnectionString(connectionString);
  const jobs = service.getQueueClient('video-jobs');
  const poison = service.getQueueClient('video-jobs-poison');

  return {
    async receive(hideSeconds) {
      const { receivedMessageItems } = await jobs.receiveMessages({ numberOfMessages: 1, visibilityTimeout: hideSeconds });
      const m = receivedMessageItems[0];
      if (!m) return null;
      let receipt = m.popReceipt;
      return {
        job: readJob(m.messageText),
        attempts: m.dequeueCount,
        async hideFor(seconds) {
          receipt = (await jobs.updateMessage(m.messageId, receipt, undefined, seconds)).popReceipt;
        },
        async done() { await jobs.deleteMessage(m.messageId, receipt); },
        // Dead-letter queue: broken jobs are set aside here so they can't block the others.
        async setAside() {
          await poison.createIfNotExists();
          await poison.sendMessage(m.messageText);
          await jobs.deleteMessage(m.messageId, receipt);
        },
      };
    },
    async send(job, delaySeconds = 0) {
      await jobs.sendMessage(encode(JSON.stringify(job)), { visibilityTimeout: delaySeconds });
    },
  };
}

module.exports = { createAzureQueue, readJob };
