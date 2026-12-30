import { generateCheatsheetPrintPack } from './generateCheatsheetPrintPack';
import { addLectureSchedule } from './addLectureSchedule';
import { checkKeycloakMigration } from './checkKeycloakMigration';
import { reverseKeycloakMigration } from './reverseKeycloakMigration';
import { checkIdmEmailMappingCoverage } from './checkIdmEmailMappingCoverage';
import { currentSemSetupScript } from './currentSemSetup';
import { loadTest } from './loadTest';
import { fillIdmEmailsFromMapping } from './fillIdmEmailsFromMapping';
import { rewriteIdmUsersFromMapping } from './rewriteIdmUsersFromMapping';
import { summarizeIdmRewriteReport } from './summarizeIdmRewriteReport';
import { syncQuizResultsToLmp } from './syncQuizResultsToLmp';
import { wipeAnonAccounts } from './wipeAnonAccounts';
//import { quizLmsInfoWriter } from './quizLmsInfoWriter';
//import { exportGradingToCsv } from './exportGradingToCsv';
//import { updateGradingDatabase } from './updateGradingDatabase';

switch (process.env.SCRIPT_NAME) {
  case 'syncQuizResultsToLmp':
    syncQuizResultsToLmp().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'checkKeycloakMigration':
    checkKeycloakMigration().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'reverseKeycloakMigration':
    reverseKeycloakMigration().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'checkIdmEmailMappingCoverage':
    checkIdmEmailMappingCoverage().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'fillIdmEmailsFromMapping':
    fillIdmEmailsFromMapping().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'rewriteIdmUsersFromMapping':
    rewriteIdmUsersFromMapping().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'summarizeIdmRewriteReport':
    summarizeIdmRewriteReport().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'wipeAnonAccounts':
    wipeAnonAccounts().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'generateCheatsheetPrintPack':
    generateCheatsheetPrintPack().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    break;
  case 'addLectureSchedule':
    addLectureSchedule();
    break;
  case 'currentSemSetup':
    currentSemSetupScript();
    break;
  //case 'updateGradingDatabase':
  //  updateGradingDatabase();
   // break;
  //case 'exportGradingToCsv':
  //  exportGradingToCsv();
  //  break;
  // case 'quizLmsInfoWriter':
  //  quizLmsInfoWriter();
  //  break;
  case 'loadTest':
    loadTest();
    break;
  default:
    console.log('Invalid script name');
}
