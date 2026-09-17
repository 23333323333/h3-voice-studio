const el = (id) => document.getElementById(id)

const state = {
  assets: [],
  session: null,
  pipelineId: null,
  stages: [],
  timer: null,
  current: 'story',
  settings: null,
  revision: '',
  features: {},
  playerUrl: '',
  planSeconds: null,
  busy: Object.create(null),
}
