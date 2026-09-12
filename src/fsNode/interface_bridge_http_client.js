const _ = require('lodash')

// this requires a polyfill for the node globals
const stream = require('stream')


const { Directory } = require('./directory.js')
module.exports = () => Directory("/", Interface());


function isBasic (x) {
  return _.isBoolean(x) || _.isNumber(x) || _.isString(x)
}

function queryStr (m) {
  // this feels like a _lot_
  // drop empty strings & arrays, drop null && undefined, stringify things that aren't basic types
  m = Object.fromEntries(
        Object.entries(m)
        .map(([k, v]) => (
          isBasic(v) ? [k, v] :
          _.isEmpty(v) ? null :
          [k, JSON.stringify(v)]
        ))
        .filter(kv => kv)
    );

  return (new URLSearchParams(m)).toString()
}

function callUrl (fsNode, call, params) {
  // stupid carveout for the root, avoids double leading slashes
  const path = fsNode.relativePath != '' 
    ? `/${fsNode.relativePath}`
    : '';

  params = params || {};
  params.call = call;

  return `/🪴${path}?${queryStr(params)}`;
}


function SubManager () {
  const subListeners = {};
  const unrecognizedSubEvents = {};
  const channel = new EventSource('/🪴?sub-events=true');
  
  const isReadyPromise = new Promise((resolve, reject) => {
    const readyState = channel.readyState;
    if (readyState != EventSource.CONNECTING) {
      return resolve(readyState == EventSource.OPEN)
    }
    channel.onopen  = (e) => { resolve(true);  channel.onopen = null; channel.onerror = null; console.log("sub channel open:", e); }
    channel.onerror = (e) => { resolve(false); channel.onopen = null; channel.onerror = null; console.error("error opening sub channel:", e); }
  });

  channel.onmessage = (sseEvent) => {
    const {subId, event} = JSON.parse(sseEvent.data);
    const [fsNode, listener] = subListeners[subId];
    if (listener) {
      return listener(event, fsNode);
    }
    // I *SPECULATE* that sub events might arrive at the client before the subscription itself does
    // therefore, if I recieve an event but don't recognize the subId, I will be a little patient
    else {
      console.log('unrecognized sub event', {subId, event});
      let backlog = unrecognizedSubEvents[subId];
      if (!backlog) {
        unrecognizedSubEvents[subId] = [];
        backlog = unrecognizedSubEvents[subId];
      }
      backlog.push(event);
    }
  };

  return {
    sub: function (fsNode, events, paths, listener, opts) {
      let subId = null;
      let unsubbed = null;
      const includeErrors = events.includes("error") || events.includes("all");

      // after the channel is ready, register the subscription
      (isReadyPromise
        .then(isReady => {
          if (!unsubbed) {
            if (!isReady) {
              throw new Error("Failed to connect to subscription event stream")
            }
            return callUrl(fsNode, 'sub', {paths, events, opts})
          }})
        .then(async (res) => {
          if (res?.status != 200) {
              throw res;
          }

          const json = await res.json();
          subId = json.subId;
          subListeners[res] = [fsNode, listener];

          for (const event of unrecognizedSubEvents[subId] || []) {
            console.log('PROCESSING unrecognized event', {subId, event});
            listener(event, fsNode);
          }})
        .catch(error => { includeErrors
            if (includeErrors) {
              listener(error, fsNode);
            } else {
              throw error;
            }
          })
      );

      // immediately return the unsub function
      return () => {
        unsubbed = true;
        if (subId) {
          delete subs[subId];
          fetch(callUrl(self, 'sub', {subId, unsub: true })); 
        }
      }
    },
  }
}

function canBeWriteData (maybeData) {
  return (
    _.isString(maybeData) || 
    _.isBuffer(maybeData) || 
    maybeData instanceof stream.Readable 
  )
}

function Interface () {
  const subManager = SubManager();

  return {
    children: async function () {
      const res = await fetch(callUrl(this, 'children'));
      if (res.status !== 200) {
        throw await res.json();         
      }

      const names = await res.json();
      return names.map(name => this.walk(name))
    },

    delete: async function (path) {
      if (path) {
        return this.walk(path).delete();
      }

      const res = await fetch(callUrl(this, 'delete'), {method: 'POST'});
      if (res.status !== 200) {
        throw await res.json(); 
      }
      
      const { path: newPath } = await res.json()
      return this.root.walk(newPath);    
    },

    info: async function (path) {
      if (path) {
        return this.walk(path).info();
      }

      const res = await fetch(callUrl(this, 'info'))
      if (res.status !== 200) {
        throw await res.json();     
      }

      const json = await res.json();
      console.log("info", {json})

      return json;
    },

    makeDir: async function (path) {
      if (path) {
        return this.walk(path).makeDir();
      }

      const res = await fetch(callUrl(this, 'makeDir'), {method: 'POST'});
      if (res.status !== 200) {
        throw await res.json(); 
      }
      
      const { path: newPath } = await res.json()
      return this.root.walk(newPath);    
    },

    move: async function (path, opts) {
      const res = await fetch(callUrl(this, 'move', {path, opts}), {method: 'POST'});
      if (res.status !== 200) {
        throw await res.json(); 
      }
      
      const { path: newPath } = await res.json()
      return this.root.walk(newPath);
    },

    read: async function (start, end) {
      const res = await fetch(callUrl(this, 'read', {start, end}))
      if (res.status !== 200) {
        throw await res.json(); 
      }

      return res.body;
    },

    readAll: async function () {
      const res = await fetch(callUrl(this, 'read'))
      if (res.status !== 200) {
        throw await res.json(); 
      }

      return res.arrayBuffer();
    },

    sub: function (events, paths, listener, opts) {

      // paths and events are optional, grant them defaults and shuffle the args down
      if (_.isFunction(events)) {
        opts = paths;
        listener = events;
        paths = ["."];
        events = ["all"];
      } else if (_.isFunction(paths)) {
        opts = listener;
        listener = paths;
        paths = events;
        events = ["all"];
      }

      // massage args into expected shapes
      if (!_.isArray(events)) {
        events = [events];
      }
      if (!_.isArray(paths)) {
        paths = [paths];
      }

      return subManager.sub(this, events, paths, listener, opts);
    },

    touch: async function (path) {
      if (path) {
        return this.walk(path).touch();
      }

      const res = await fetch(callUrl(this, 'touch'), {method: 'POST'});
      if (res.status !== 200) {
        throw await res.json(); 
      }
      
      const { path: newPath } = await res.json()
      return this.root.walk(newPath);        
    },

    write: async function (path, data, opts) {

      // because path is optional and data is not, we have to check whether arg2 can be data
      // if a path WAS given, we walk it FIRST, so after this point, we can normalize our args
      if (canBeWriteData(data)) {
        return this.walk(path).write(data, opts);
      }

      // realign args
      opts = data;
      data = path;
      path = null;

      // console.log("write", this.absolutePath, {path, data, opts})

      // note: this flatly does not work in firefox
      // https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API#browser_compatibility
      // https://bugzilla.mozilla.org/show_bug.cgi?id=1387483
      // also note that chrome requires http/2 and https
      // see also: https://developer.chrome.com/docs/capabilities/web-apis/fetch-streaming-requests

      const res = await fetch(callUrl(this, 'write', opts), {method: 'POST', body: data});
      if (res.status !== 200) {
        throw await res.json(); 
      }
      
      const { path: newPath } = await res.json();
      return this.root.walk(newPath);    
    },

  }
}