import { z } from 'zod';
import { MAX_WORLD_SIZE } from './islands.js';

const point = z.object({ x: z.number().finite().min(0).max(MAX_WORLD_SIZE), z: z.number().finite().min(0).max(MAX_WORLD_SIZE) });
const id = z.number().int().positive();
const hero = z.enum(['warden', 'mage', 'tide']);
const race = z.enum(['human', 'elf']);
const code = z.string().regex(/^[A-Z0-9]{6}$/);
const password = z.string().min(1).max(128);
const verificationToken = z.string().trim().min(1).max(2048).optional();
const command = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['move', 'attackMove']), ids: z.array(id).min(1).max(80), point }),
  z.object({ action: z.enum(['attack', 'gather', 'pickup', 'construct']), ids: z.array(id).min(1).max(80), target: id }),
  z.object({ action: z.enum(['stop']), ids: z.array(id).min(1).max(80) }),
  z.object({ action: z.literal('build'), ids: z.array(id).min(1).max(80), kind: z.enum(['keep', 'lodge', 'barracks', 'sanctuary', 'tower']), point }),
  z.object({ action: z.literal('train'), building: id, kind: z.enum(['worker', 'guard', 'ranger', 'ram', 'mender', 'hero']) }),
  z.object({ action: z.literal('rally'), building: id, point }),
  z.object({ action: z.literal('upgrade'), building: id }),
  z.object({ action: z.literal('learn'), hero: id, skill: z.number().int().min(0).max(3) }),
  z.object({ action: z.literal('cast'), hero: id, skill: z.number().int().min(0).max(3), point }),
  z.object({ action: z.literal('buy'), hero: id, item: z.enum(['salve', 'draught', 'boots', 'edge', 'charm', 'pearl']) }),
  z.object({ action: z.enum(['use', 'drop']), hero: id, slot: z.number().int().min(0).max(5) }),
]);
export const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create'), name: z.string().trim().min(1).max(24), hero, mode: z.enum(['ffa', 'teams']), multi: z.boolean().optional(), roomName: z.string().trim().min(1).max(48).optional(), password: password.optional(), verificationToken }),
  z.object({ type: z.literal('join'), code, name: z.string().trim().min(1).max(24), hero, password: password.optional(), verificationToken }),
  z.object({ type: z.literal('list') }),
  z.object({ type: z.literal('clientFeatures'), races: z.boolean(), fantasyMap: z.boolean().optional() }),
  z.object({ type: z.literal('privateAnalytics'), subject: z.object({
    subject_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    game_secret: z.string().regex(/^[0-9a-f]{64}$/),
  }).strict().nullable() }).strict(),
  z.object({ type: z.literal('resume'), code, token: z.string().min(32).max(128) }),
  z.object({ type: z.literal('configure'), slot: z.number().int().min(0).max(23), controller: z.enum(['open', 'closed', 'ai', 'human']), hero, team: z.number().int().min(0).max(23), difficulty: z.enum(['easy', 'normal']).optional() }),
  z.object({ type: z.literal('computerRatio'), computersPerHuman: z.number().int().min(1).max(2) }),
  z.object({ type: z.literal('mapChoice'), map: z.enum(['islands', 'fantasy']) }),
  z.object({ type: z.literal('profile'), name: z.string().trim().min(1).max(24), hero, race: race.optional() }),
  z.object({ type: z.literal('ready'), ready: z.boolean() }),
  z.object({ type: z.literal('synced'), tick: z.number().int().nonnegative(), fogRle: z.boolean().optional(), stateDelta: z.boolean().optional() }),
  z.object({ type: z.literal('chat'), channel: z.enum(['all', 'allies']), text: z.string().trim().min(1).max(240).refine(text => [...text].every(char => char.codePointAt(0) >= 32 && char.codePointAt(0) !== 127)) }),
  z.object({ type: z.enum(['start', 'leave', 'abandon', 'resign', 'exit', 'cancelQueue']) }),
  z.object({ type: z.literal('command'), seq: z.number().int().positive(), command }),
]);
