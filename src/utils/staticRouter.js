const express = require('express')
const { dirname, resolve, relative } = require("path")
const { exists, isDir, isFile, dirChildren } = require('./fs.js')

const staticPathSuffix = "/.spiderplant/static";


/*
  consider places that MIGHT be responsive to /A/B/C/D.txt

  ====    
    the request itself:
      /A/B/C/D.txt

    static paths, WITH prefix:
      /A/B/C/.static/D.txt
      /A/B/.static/C/D.txt
      /A/.static/B/C/D.txt

    static paths, WITHOUT prefix:
      /A/B/C/.static/D.txt
      /A/B/.static/D.txt
      /A/.static/D.txt

  what about partial prefixes?
      /A/.static/C/D.txt - do I expect this to work?
  ====

  the expected usecase is this:
    - one static folder at the root
    - everyone reaches into it as though they owned it themselves
    - deeper layers can replace the 'base' files with their own at will

  if we keep the prefix (first example), control runs the wrong way
    - it gives the ROOT a way to override the statics of the LEAVES
    - this is backwards, we want the leaves to override the root

  Therefore, we want the second world, static paths without prefix
  but, we don't want the static folders to be flat, you should be able to tunnel into them
  therefore, we have to make a clear decision about where the 'module path' ends, and the 'static path' begins,
  so that we can hold the static path steady as we walk backwards along the module path

  here in the handler, we just see the request - we don't know which module it's coming from
  SO, here's what we're going to do:
    modulePath - the part of the request path that actually exists
    staticPath - the rest of the path

  whatever actually exists is taken as the "source" of the static request,
  the rest is taken as the 'static path', ie where in any static directory to look for the asset

  note that an empty static path will attempt to respond with index.html, as usual for express.static
*/



async function closestExisting (path) {
  const parent = dirname(path);
  return (
    ((path == parent) && path)     || // if we are at the root, we exist
    ((await exists(path)) && path) || // if we exist, we exist
    closestExisting(parent)           // otherwise, back up one step and try again
  );
}

const handlerCache = {};

async function fsNodeStaticHandler (fsNode) {
  const { relativePath } = fsNode;
  // console.log("fsNodeStaticHandler 1", fsNode, handlerCache[relativePath])

  if (handlerCache[relativePath]) {
    // console.log("fsNodeStaticHandler 1.5", fsNode, handlerCache[relativePath])
    return handlerCache[relativePath];
  }
  
  const isRoot = fsNode.relativePath == "";
  const staticPath = resolve(fsNode.absolutePath, ".spiderplant", "static");
  const hasStatic = await isDir(staticPath);

  const staticHandler = hasStatic && express.static(staticPath);
  const parentHandler = !isRoot && (await fsNodeStaticHandler(fsNode.parent));
  let handler;

  if      ( parentHandler && !staticHandler) { handler = parentHandler; }
  else if (!parentHandler &&  staticHandler) { handler = staticHandler; }
  else if ( parentHandler &&  staticHandler) { handler = (req, res, next) => {
                                                            const parentNext = (err) => err ? next(err) : parentHandler(req, res, next);
                                                            staticHandler(req, res, parentNext)};}
  else if (!parentHandler && !staticHandler) { handler = (req, res, next) => next(); }

  handlerCache[relativePath] = handler;
  return handler;

  /*
  const wrappedHandler = (req, res, next) => {
    console.log("wrappedHandler", {
      url: req.url,
      originalUrl: req.originalUrl,
      fsNode,
      isRoot,
      staticPath,
      hasStatic,
      staticHandler,
      parentHandler,
      handler
    })

    handler(req, res, next);
  }
  handlerCache[relativePath] = wrappedHandler;
  // console.log("fsNodeStaticHandler 1", fsNode, handlerCache[relativePath])
  return wrappedHandler;
  */
}


function StaticHandler (fsNodeRoot) {
  const root = fsNodeRoot.absolutePath;

  console.log({root, fsNodeRoot})

  return async (req, res, next) => {
    const reqPathRel = req.url.startsWith("/") 
      ? req.url.substr(1) // drop the leading slash
      : req.url;
    const existingAbsPath = await closestExisting(resolve(root, reqPathRel));
    const existingRelPath = relative(root, existingAbsPath);
    const staticPath = relative(existingRelPath, reqPathRel);
    
    const fsNode = fsNodeRoot.walk(existingRelPath);
    const handler = await fsNodeStaticHandler(fsNode);


    // console.log("staticHandler", {reqPathRel, root, existingAbsPath, existingRelPath, staticPath, fsNode, handler});

    req.url = "/" + staticPath;
    handler(req, res, next);
  }
}


module.exports = StaticHandler;
