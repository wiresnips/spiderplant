const _ = require('lodash')
const { resolve } = require('path')
const express = require('express')

const { status, fsnErr } = require('./errors.js')

module.exports.FsRouter = FsRouter;



// executive decision: 
// at least for the moment, we are going to fly completely by the seat of our pants
// events will not have ids, and they will not have labels - they only have data
// if the client disconnects, we will not keep a buffer to reaprise it of what it missed
// we can reassess this decision if stability proves to be a problem in practice

const sessionSubsChannels = {};

function SubsChannel () {
  let response = null;
  let unsubFns = {};

  let allSubsCleanup = null;
  function delayedSubsCleanup () {
    allSubsCleanup = setTimeout(
      () => {
        for (const unsubFn of _.values(unsubFns)) {
          unsubFn();
        }
        unsubFns = {};
      }, 
      (5 * 60 * 1000)
    )
  }

  return {
    connect: function (newResponse) {
      if (response) {
        response.end();
      }
      if (allSubsCleanup) {
        clearTimeout(allSubsCleanup);
        allSubsCleanup = null;
      }

      response = newResponse;

      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        // prevent nginx from buffering these (shouldn't matter, but everyone says to use it)
        'X-Accel-Buffering': 'no' 
      });
      response.write('data: \n\n'); // client doesn't recognize it until we actually send something
      response.flushHeaders();
          
      const heartbeat = setInterval(() => {
          console.log('interface_bridge_http_server: heartbeat'); 
          response?.write(':\n\n')
        }, 
        (15 * 1000)
      );

      response.on('close', () => {
        console.log("interface_bridge_http_server: SubsChannel response closed")
        clearInterval(heartbeat);
        delayedSubsCleanup();
        response = null;
      })
    },

    send: function (sseEvent) {
      if (!response) {
        return console.error(`sub event ${sseEvent} on ${node.path} dropped because SSE channel was not open.`);
      }
      
      console.log(`SSE event: ${JSON.stringify(sseEvent)}`)

      response.write(
        JSON.stringify(sseEvent)
          .split("\n")
          .map(line => `data: ${line}`)
          .join("\n") 
          + "\n"
      );
    },

    sub: function (fsNode, req) {
      const self = this;
      const paths = req.query.paths && JSON.parse(req.query.paths);
      const events = req.query.events && JSON.parse(req.query.events);
      const opts = req.query.opts && JSON.parse(req.query.opts);

      const subId = nextSubId++;
      const fsSubFn = (event, node) => self.send({ subId, event });
      const unsubFn = fsNode.sub(events, paths, fsSubFn, opts);
      unsubFns[subId] = unsubFn;
      return subId;
    },

    unsub: function (req) {
      const subId = req.query.subId && JSON.parse(req.query.subId);
      const unsubFn = unsubFns[subId];
      if (unsubFn) {
        unsubFn();
        delete unsubFns[subId];
      }
    },
  }
}


function ensureSubsChannel (req, res, next) {
  if (!req.session.subsChannel) {
    req.session.subsChannel = SubsChannel();
  }
  next();
}


// see: https://github.com/wiresnips/owndir/blob/7bdb48941ba5d97ffbda2807d78b08aa804dfa67/src/fsNode/interface_client.js

function FsRequestHandler (fsNodeRoot) {
  
  // request path leads us to the target fsNode
  // ?call=<>&args=<> informs the operation
  // for specifically write, the body will carry data

  return async function (req, res, next) {
    const relPath  = req.path.replace(/^\//, "");
    const fsNode = fsNodeRoot.walk(relPath);
    const { call } = req.query

    const fsNodeResponse = (fsNode) => res.json({path: fsNode.relativePath})
    const fsErrResponse = (err) => fsnErr(err).respond(res);

    if (call == "children") {
      return fsNode.children()
        .then(children => res.json(children.map(child => child.name)))
        .catch(fsErrResponse);
    } 

    else if (call == "delete") {
      return fsNode.delete()
        .then(fsNodeResponse)
        .catch(fsErrResponse);
    } 

    else if (call == "info") {
      return fsNode.info()
        .then(info => res.json(info))
        .catch(fsErrResponse);
    } 

    else if (call == "makeDir") {
      return fsNode.makeDir()
        .then(fsNodeResponse)
        .catch(fsErrResponse);
    } 

    else if (call == "move") {
      let path = req.query.path;
      let opts = req.query.opts && JSON.parse(req.query.opts);
      return fsNode.move(path, opts)
        .then(fsNodeResponse)
        .catch(fsErrResponse);
    } 

    else if (call == "read") {
      const start = req.query.start || 0;
      const end = req.query.end || Infinity;

      return fsNode.info()
        .then(info => info?.mime && res.setHeader("content-type", info.mime))
        .then(() => fsNode.read(start, end))
        .then(stream => stream.pipe(res))
        .catch(fsErrResponse)
    } 

    else if (call == "sub") {
      const channel = req.session.subsChannel;
      if (!req.query.unsub) {
        const subId = channel.sub(fsNode, req);
        res.json({subId});
      } 
      else {
        channel.unsub(req);
        res.status(200).end();
      }
    }

    else if (call == "touch") {
      return fsNode.touch()
        .then(fsNodeResponse)
        .catch(fsErrResponse)
    } 

    else if (call == "write") {
      const opts = req.query.opts && JSON.parse(req.query.opts);
      const data = _.isEmpty(req.body) ? null : req.body;

      return fsNode.write(data, opts)
        .then(success => res.json(success))
        .catch(fsErrResponse)
    }
  }
}


function disableCache (req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Expires', '0');
  next();
}



function FsRouter (root) {
  const router = express.Router();
  
  // park the endpoint for SSSE sub events at the root, gated behind a query-param
  // this is a little derpy, but it's a long way from the dumbest thing in this repo
  router.get("/", (req, res, next) => {
    if (!req.query?.['sub-events']) {
      return next();
    }
    if (!sessionSubsChannels[req.sessionID]) {
      sessionSubsChannels[req.sessionID] = SubsChannel();
    }
    sessionSubsChannels[req.sessionID].connect(res);
  });

  router.use(disableCache, FsRequestHandler(root));
  return router;
}
