import nodemailer from 'nodemailer';

const ADDRESS = 'dragonislesapp@gmail.com';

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
    async roomCreated({ code, roomName }) {
      const sending = mailTransport.sendMail({
        from: `Red Dragon Isles <${ADDRESS}>`,
        to: ADDRESS,
        subject: 'New Red Dragon Isles War Room',
        text: `A new War Room was created.\n\nRoom: ${roomName || 'War Room'}\nCode: ${code}\nCreated at: ${new Date().toISOString()}\n`,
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
