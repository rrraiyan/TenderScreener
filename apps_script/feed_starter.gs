/**
 * TenderScreener feed starter: starts the daily feed job on GitHub every morning.
 *
 * The hosted dashboards (webapp/) read the notices that .github/workflows/publish.yml publishes each
 * morning. GitHub's own scheduler can start runs late or skip a day, while Google's time triggers are
 * reliable, so this small script asks GitHub to run the job at about 06:30 Dhaka.
 *
 * Setup (once, in the repository owner's Google account):
 *   1. Create a project at script.google.com and paste this file in.
 *   2. Create a fine-grained GitHub token for this repository only, with Actions: Read and write.
 *      Note its expiry date: replace it in the script properties before then.
 *   3. In Project settings → Script properties add GITHUB_REPO (owner/name) and GITHUB_PAT (the token).
 *   4. Run installFeedTrigger() once and allow it. It starts one run straight away as a test.
 * The token stays in this project's script properties; nothing else can read it.
 */

function installFeedTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'startFeed'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('startFeed').timeBased().everyDays(1).atHour(6).nearMinute(30)
    .inTimezone('Asia/Dhaka').create();
  Logger.log('Daily trigger installed: about 06:30 Dhaka every day. Starting a test run now...');
  startFeed();
}

/** Called by the trigger (or run by hand): asks GitHub to run the feed workflow on main. */
function startFeed() {
  var props = PropertiesService.getScriptProperties();
  var repo = String(props.getProperty('GITHUB_REPO') || '').trim();
  var pat = String(props.getProperty('GITHUB_PAT') || '').trim();
  if (!repo || !pat) throw new Error('Add GITHUB_REPO and GITHUB_PAT in Project settings → Script properties.');
  var res = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/actions/workflows/publish.yml/dispatches', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + pat, Accept: 'application/vnd.github+json' },
    payload: JSON.stringify({ ref: 'main' }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 204) {
    throw new Error('GitHub refused (' + res.getResponseCode() + '): ' + res.getContentText().slice(0, 300) +
                    '\nCheck GITHUB_REPO, that the token has not expired and has Actions: Read and write on that repository,' +
                    ' and that the workflow is turned on in the repository\'s Actions tab.');
  }
  Logger.log('Feed job started for ' + repo + '. The new feed is live in about 10-20 minutes.');
}
