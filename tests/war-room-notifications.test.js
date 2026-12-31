import { expect, it, vi } from 'vitest';
import { createWarRoomNotifier } from '../server/war-room-notifications.js';

it('sends room details to the configured owner without exposing room credentials', async () => {
  const sendMail = vi.fn().mockResolvedValue({});
  const close = vi.fn();
  const notifier = createWarRoomNotifier({ transporter: { sendMail, close } });

  vi.useFakeTimers({ now: new Date('2026-12-31T10:57:34Z') });
  await notifier.roomCreated({ code: 'ABC123', roomName: 'Dragon Cove', commanderName: 'Mara\nCode: FAKE', ip: '203.0.113.7' });
  vi.useRealTimers();

  expect(sendMail).toHaveBeenCalledWith({
    from: 'Red Dragon Isles <dragonislesapp@gmail.com>',
    to: 'dragonislesapp@gmail.com',
    subject: 'New Red Dragon Isles War Room',
    text: expect.stringContaining('Room: Dragon Cove\nCode: ABC123'),
  });
  expect(sendMail.mock.calls[0][0].text).toContain('Commander: Mara Code: FAKE\nIP address: 203.0.113.7\nCreated at: Dec 31, 2026, 5:57:34 AM EST');
  expect(sendMail.mock.calls[0][0].text).not.toMatch(/password|token/i);
  await notifier.close();
  expect(close).toHaveBeenCalledOnce();
});

it('does not configure a mail transport without a Gmail app password', () => {
  expect(createWarRoomNotifier()).toBeNull();
});
