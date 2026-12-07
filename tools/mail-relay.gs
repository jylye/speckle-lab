// Speckle Lab email relay. Paste into a new Google Apps Script project (script.google.com).
// 1. Project Settings > Script properties > add KEY with any long random phrase.
// 2. Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone.
// 3. Copy the web app URL. In Cloudflare add secrets MAIL_RELAY_URL (that URL) and MAIL_RELAY_KEY (the same phrase).
function doPost(e) {
  var d = JSON.parse(e.postData.contents);
  if (d.key !== PropertiesService.getScriptProperties().getProperty('KEY')) return ContentService.createTextOutput('denied');
  MailApp.sendEmail({
    to: Session.getEffectiveUser().getEmail(),
    bcc: d.to.join(','),
    subject: d.subject,
    htmlBody: d.html,
    body: d.text,
    name: 'Speckle Lab'
  });
  return ContentService.createTextOutput('ok');
}
