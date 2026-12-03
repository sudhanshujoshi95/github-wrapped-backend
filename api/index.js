'use strict';

// Vercel entry point: every request is rewritten here (see vercel.json) and handled by the
// Express app. Living under api/ lets vercel.json give it a longer time limit than the 10s
// default, which a first lookup of a very active profile can need.
module.exports = require('../server.js');
