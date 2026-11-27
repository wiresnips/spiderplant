// in the client, this requires a polyfill for the node globals
const { resolve, relative, isAbsolute, basename } = require('path')
const { status, fsnErr } = require('./errors.js')


const decoder = (function () {
  const decoders = {}

  return function (encoding) {
    encoding = encoding || 'utf-8'

    let decoder = decoders[encoding]
    if (!decoder) {
      decoder = new TextDecoder(encoding)
      decoders[encoding] = decoder
    }

    return decoder;
  }
})()


function isPathAboveRoot (root, path) {
  return relative(root, path).startsWith('..');
}

const InterfaceMethods = [
  "children", "delete", "info", "makeDir", "move", "read", "readAll", "sub", "touch", "write",
]


function Directory (root, Interface) {

  const DirProto = {
    walk: function (path) {
      const absPath = resolve(root, this.relativePath, path);
      // console.log('WALK', { fsNode: this, path, absPath, isPathAboveRoot: isPathAboveRoot(root, absPath) })

      if (isPathAboveRoot(root, absPath)) {
        console.error("requestedPathAboveRoot", {root, path, absPath})
        process.exit(1)
      }

      return isPathAboveRoot(root, absPath)
        ? Node(absPath, OutOfBounds())
        : Node(absPath, Interface) 
    },

    get parent() {
      return this.walk('..')
    },

    get root() {
      return this.walk('/')
    },

    // this getter will exist on fsNode, injected by Spiderplant.injectFsInterface
    // get module() {
    //   return Spiderplant(this.relativePath);
    // },

    text: async function (encoding) {
      return this.readAll().then(buffer => decoder(encoding).decode(buffer))
    },

    // this "works" in the client, but it ends up being _very_ chatty
    // consider moving to the layer below, even though it doesn't really belong there
    files: async function () {
      return this.children()
        .then(children => 
          children.map(async (child) => {
            const { isFile } = await child.info();
            return [isFile, child]
          }))
        .then(children => Promise.all(children))
        .then(children => 
          children.filter(([isFile, child]) => isFile)
                  .map(([isFile, child]) => child))
    },

    // same as files, consider optimizing this for the client
    folders: async function () {
      return this.children()
        .then(children => 
          children.map(async (child) => {
            const { isDirectory } = await child.info();
            return [isDirectory, child]
          }))
        .then(children => Promise.all(children))
        .then(children => 
          children.filter(([isDirectory, child]) => isDirectory)
                  .map(([isDirectory, child]) => child))
    },
    
    // ignore permissions for now - need to rethink how this will be specified
    canRead: async function () { return !this.path.includes(".git/") },
    canWrite: async function () { return !this.path.includes(".spiderplant") && !this.path.includes(".git/") },
    canReadAll: async function () { return !this.path.includes(".git/") },
    canWriteAll: async function () { return !this.path.includes(".spiderplant") && !this.path.includes(".git/") },
  }
  Object.setPrototypeOf(Interface, DirProto);

  // not sure whether this is the right place for this ... 
  function ErrorInterface (error) {
    const f = (...args) => { throw error }
    const WrappedInterface = InterfaceMethods.reduce((intface, method) => {
      intface[method] = f;
      return intface
    }, Object.create(DirProto))
    
    return WrappedInterface;
  }

  const OutOfBounds = () => {
    try {
      return ErrorInterface(fsnErr("Out of Bounds", status.forbidden));
    } catch (e) {
      return ErrorInterface(e);
    }
  }
  

  function Node (path, proto) {
    const absolutePath = resolve(root, path);
    const relativePath = relative(root, absolutePath);
    const name = basename(absolutePath);
    
    // okay, javascript, what SHOULD the syntax have been here?
    const node = Object.create(proto);
    Object.assign(node, {
      name,
      absolutePath,
      relativePath,
      path: relativePath
    })

    return node;
  }

  return Node('', Interface);
}


module.exports.Directory = Directory



