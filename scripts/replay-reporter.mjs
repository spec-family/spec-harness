/**
 * The reporter `replay-mutants.mjs` runs each test file with: one line as a
 * test starts and one as it ends, with its state and time, and one as its
 * file ends. Written as they happen, so that a file the replay stops at its
 * cap has said which tests ended and which one was still running.
 */
export default class ReplayReporter {
  onTestCaseReady(test) {
    process.stdout.write(`@@start ${test.fullName}\n`);
  }

  onTestCaseResult(test) {
    const duration = Math.round(test.diagnostic()?.duration ?? 0);
    process.stdout.write(`@@end ${test.result().state} ${duration} ${test.fullName}\n`);
  }

  onTestModuleEnd(module) {
    const [error] = module.errors();
    const said = error === undefined ? '' : ` ${String(error.message).split('\n')[0]}`;
    process.stdout.write(`@@module ${module.state()}${said}\n`);
  }
}
