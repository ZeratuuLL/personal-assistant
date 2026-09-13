// Public configuration subset observed September 7, 2026; no user state.
export const commonConfigFixture = {
  PING_DOMAIN:'https://signin.delta.com', OAUTH2:'/as/authorization.oauth2?',
  CLIENT_ID:'client_id', CLIENT_ID_VALUE:'deltacom', SCOPE:'scope', SCOPE_VALUE:'openid', SCOPE_VALUE_RM:'openid',
  RESPONSE_TYPE:'response_type', RESPONSE_TYPE_VALUE:'code', RESPONSE_MODE:'response_mode', RESPONSE_MODE_VALUE:'pi.flow',
  CODE_CHALLENGE_METHOD:'code_challenge_method', CODE_CHALLENGE_METHOD_VALUE:'S256', CODE_CHALLENGE:'code_challenge',
  VERSION_PARAMETER:'v', VERSION_PARAMETER_RBA_LEARNING_VALUE:'4L',
  enableRBA:true, enableRBALearning:true, RBA_APPS:['homepage','shopping-slice'],
};
export const flightConfigFixture = {SFAF:{APP_CONFIGURATIONS:{authConfig:{
  CLIENT_ID_VALUE:'xz3hnwb67dvpC42ysjma8ulR', SCOPE_VALUE:'openid', SCOPE_VALUE_RM:'openid',
}}}};
