import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node scripts/prepare-characters.js INPUT.glb OUTPUT.glb');
const source = readFileSync(input);
if (source.readUInt32LE(0) !== 0x46546c67 || source.readUInt32LE(4) !== 2) throw new Error('Expected a glTF 2 GLB.');
const jsonLength = source.readUInt32LE(12);
const model = JSON.parse(source.toString('utf8', 20, 20 + jsonLength));
if (model.buffers.length !== 1 || model.buffers[0].uri || model.extensionsUsed?.length) throw new Error('Expected a self-contained, uncompressed KayKit GLB.');
const binary = source.subarray(28 + jsonLength);
const names = ['Idle', 'Walking_A', 'Running_A', '1H_Melee_Attack_Chop', 'Interact', 'Spellcasting', 'PickUp', 'Spellcast_Raise'];
model.animations = names.map(name => {
  const clip = model.animations.find(animation => animation.name === name);
  if (!clip) throw new Error(`Missing animation: ${name}`);
  return clip;
});

const accessorIds = new Set();
const references = [];
const reference = (object, key) => {
  if (object[key] === undefined) return;
  accessorIds.add(object[key]); references.push([object, key]);
};
for (const mesh of model.meshes) for (const primitive of mesh.primitives) {
  reference(primitive, 'indices');
  for (const key of Object.keys(primitive.attributes)) reference(primitive.attributes, key);
  for (const target of primitive.targets || []) for (const key of Object.keys(target)) reference(target, key);
}
for (const skin of model.skins || []) reference(skin, 'inverseBindMatrices');
for (const animation of model.animations) for (const sampler of animation.samplers) {
  reference(sampler, 'input'); reference(sampler, 'output');
}
const accessorMap = new Map([...accessorIds].map((id, i) => [id, i]));
model.accessors = [...accessorIds].map(id => model.accessors[id]);
for (const [object, key] of references) object[key] = accessorMap.get(object[key]);

const views = new Set(), viewReferences = [];
const viewReference = (object, key) => {
  if (object[key] === undefined) return;
  views.add(object[key]); viewReferences.push([object, key]);
};
for (const accessor of model.accessors) {
  viewReference(accessor, 'bufferView');
  if (accessor.sparse) {
    viewReference(accessor.sparse.indices, 'bufferView'); viewReference(accessor.sparse.values, 'bufferView');
  }
}
for (const image of model.images || []) {
  if (image.uri) throw new Error('Expected embedded textures.');
  viewReference(image, 'bufferView');
}
const chunks = [];
let offset = 0;
const viewMap = new Map();
const compactViews = [];
for (const id of views) {
  const view = model.bufferViews[id], bytes = binary.subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength);
  const padding = (4 - bytes.length % 4) % 4;
  viewMap.set(id, compactViews.length);
  compactViews.push({ ...view, byteOffset: offset });
  chunks.push(bytes, Buffer.alloc(padding)); offset += bytes.length + padding;
}
for (const [object, key] of viewReferences) object[key] = viewMap.get(object[key]);
model.bufferViews = compactViews;
model.buffers[0].byteLength = offset;
const json = Buffer.from(JSON.stringify(model));
const paddedJson = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
const header = Buffer.alloc(20), binHeader = Buffer.alloc(8);
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
header.writeUInt32LE(28 + paddedJson.length + offset, 8);
header.writeUInt32LE(paddedJson.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
binHeader.writeUInt32LE(offset, 0); binHeader.writeUInt32LE(0x004e4942, 4);
const result = Buffer.concat([header, paddedJson, binHeader, ...chunks]);
writeFileSync(output, result);
console.log(`${input}: ${source.length} -> ${result.length} bytes; ${model.animations.length} retained animations`);
