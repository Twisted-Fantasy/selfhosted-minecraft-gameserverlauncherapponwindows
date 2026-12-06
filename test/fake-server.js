// Pretends to be a Minecraft server: prints startup lines, reacts to commands on stdin.
const readline = require('readline');
const ts = () => '[12:00:00 INFO]: ';
console.log(ts() + 'Starting minecraft server version 26.3');
console.log('ARGS ' + process.argv.slice(2).join(' '));
setTimeout(() => console.log(ts() + 'Done (1.234s)! For help, type "help"'), 200);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (l) => {
  if (l === 'stop') { console.log(ts() + 'Stopping server'); setTimeout(() => process.exit(0), 100); }
  else if (l === 'crash') process.exit(3);
  else if (l.startsWith('join ')) console.log(ts() + l.slice(5) + ' joined the game');
  else if (l.startsWith('leave ')) console.log(ts() + l.slice(6) + ' left the game');
  else console.log(ts() + 'echo ' + l);
});
