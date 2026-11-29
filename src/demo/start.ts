import { resolveProvider } from './assistant.js';
import { createDemoServer } from './server.js';

try {
  const application = await createDemoServer();
  await application.listen(4311, '127.0.0.1');
  process.stdout.write('Local demo API ready on 127.0.0.1:4311; data resets when stopped.\n');
  const provider = resolveProvider();
  process.stdout.write(provider
    ? `AI assistant: on (Claude via ${provider.name}; questions and the fictional demo figures it looks up are sent there).\n`
    : 'AI assistant: off. Put OPENROUTER_API_KEY=... or ANTHROPIC_API_KEY=... in a .env file in the project folder and restart to enable it.\n');
} catch {
  process.stderr.write('Could not start the local demo API. Check whether port 4311 is available.\n');
  process.exitCode = 1;
}