import { type JobDelivery, parseJobMessage } from './job-delivery';

/** Publish lookup-only messages using the configured Azure Queue server identity. */
export function createAzureJobDelivery(config: {
  account: string;
  queue: string;
  getStorageToken(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
}): JobDelivery {
  if (
    !/^[a-z0-9]{3,24}$/.test(config.account) ||
    !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.queue)
  ) {
    throw new Error('Invalid Azure Queue configuration.');
  }
  return {
    async enqueue(message) {
      const signal = AbortSignal.timeout(10_000);
      const text = btoa(JSON.stringify(parseJobMessage(message)));
      const token = await config.getStorageToken(signal);
      signal.throwIfAborted();
      const response = await (config.fetcher ?? fetch)(
        `https://${config.account}.queue.core.windows.net/${config.queue}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'x-ms-version': '2023-11-03',
            'x-ms-date': new Date().toUTCString(),
            'Content-Type': 'application/xml',
          },
          body: `<QueueMessage><MessageText>${text}</MessageText></QueueMessage>`,
          redirect: 'error',
          signal,
        },
      );
      await response.body?.cancel().catch(() => {});
      if (response.status !== 201) throw new Error('Azure job delivery failed.');
    },
  };
}
