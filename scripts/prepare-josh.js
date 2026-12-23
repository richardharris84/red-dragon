import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { joshTopics } from '../server/josh-templates.js';

const replies = joshTopics.flatMap(topic => topic.advice.map(advice => ({ word: topic.word, message: `About "${topic.word}": ${advice}` })));
const script = fileURLToPath(new URL('../server/vendor/cowsay/cowsay', import.meta.url)).replaceAll('\\', '/');
const cow = fileURLToPath(new URL('../server/vendor/cowsay/dragon.cow', import.meta.url)).replaceAll('\\', '/');
const program = `
use JSON::PP;
my ($script, $cow) = @ARGV;
my $json = do { local $/; <STDIN> };
my $items = decode_json($json);
for my $item (@$items) {
    my $message = $item->{message};
    my $art = "";
    open my $input, "<", \\$message or die $!;
    open my $output, ">", \\$art or die $!;
    {
        local *STDIN = $input;
        local *STDOUT = $output;
        local @ARGV = ("-f", $cow, "-n");
        @balloon_lines = ();
        do $script;
        die $@ if $@;
    }
    $item->{art} = $art;
}
print encode_json($items);
`;
const stdout = await new Promise((resolve, reject) => {
  const child = execFile(process.env.PERL_BIN || 'perl', ['-e', program, script, cow], { timeout: 120000, maxBuffer: 2 * 1024 * 1024 }, (error, output) => error ? reject(error) : resolve(output));
  child.stdin.on('error', reject); child.stdin.end(JSON.stringify(replies));
});
const generated = JSON.parse(stdout);
if (generated.length !== 100 || generated.some(reply => !reply.art.includes(reply.word) || !reply.art.includes('/0  0'))) {
  throw new Error('Expected 100 complete original cowsay dragon replies.');
}
await writeFile(new URL('../server/josh-seeds.json', import.meta.url), `${JSON.stringify(generated, null, 2)}\n`);
console.log('Prepared 100 complete original cowsay dragon replies.');
