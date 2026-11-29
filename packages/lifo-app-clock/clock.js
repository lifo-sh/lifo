// `clock`: the terminal command the Clock package adds (its package.json lifo.commands), run by
// the Lifo runtime like any Lifo package command.
export default async function clock(ctx) {
  const now = new Date();
  ctx.stdout.write(`${now.toLocaleTimeString()}  ${now.toDateString()}\n`);
  if (ctx.args[0] === 'open') ctx.stdout.write('open it with: desktop open clock\n');
  return 0;
}
