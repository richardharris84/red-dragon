import nodemailer from 'nodemailer';

const ADDRESS = 'dragonislesapp@gmail.com';
// Shows EST in winter and EDT in summer.
const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});
const oneLine = value => String(value).replace(/[\p{Cc}\u2028\u2029]+/gu, ' ');

export function createWarRoomNotifier({ appPassword, transporter } = {}) {
  if (!transporter && !appPassword?.trim()) return null;
  const mailTransport = transporter || nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: ADDRESS, pass: appPassword.replace(/\s/g, '') },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });
  const pending = new Set();

  return {
    async roomCreated({ code, roomName, commanderName, ip }) {
      const sending = mailTransport.sendMail({
        from: `Red Dragon Isles <${ADDRESS}>`,
        to: ADDRESS,
        subject: 'New Red Dragon Isles War Room',
        text: `A new War Room was created.\n\nRoom: ${oneLine(roomName || 'War Room')}\nCode: ${code}\nCommander: ${oneLine(commanderName || 'Unknown')}\nIP address: ${ip || 'Unknown'}\nCreated at: ${eastern.format(new Date())}\n`,
      });
      pending.add(sending);
      try { await sending; }
      finally { pending.delete(sending); }
    },
    async close() {
      await Promise.allSettled([...pending]);
      mailTransport.close();
    },
  };
}
