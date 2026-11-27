/*
  This is not a complete file. 
  The "build" process is going to start with this, and inline a 
  bunch of code that requires the `.spiderplant` modules of each directory

  Yes, that is literally how this works. 
  No, I am not ashamed of myself.
*/

import { resolve, relative, dirname } from 'path';

const modules = {};

function addModule (path, mod, plugins) {
  path = resolve('/', path)
  mod = mod || {}
  plugins = plugins || []

  const parent = modules[dirname(path)];
  if (parent) {
    Object.setPrototypeOf(mod, parent);
    plugins = parent.S.plugins.filter(p => p.propagate).concat(plugins);
    parent.S.children.push(mod)
    parent.S.children.sort((a, b) => a.S.path > b.S.path ? 1 : -1);
  }

  // don't allow the module to inherit O
  if (!mod.hasOwnProperty("O")) {
    mod.S = {};
  }
  mod.S.middleware = mod.S.middleware || [];
  mod.S.routes = mod.S.routes || [];
  mod.S.plugins = plugins;
  mod.S.path = path;
  mod.S.parent = parent;
  mod.S.children = [];
  mod.S.module = mod;

  for (const plugin of plugins) {
    plugin(mod);
  }

  modules[path] = mod;
}


export function Spiderplant (path) {
  path = resolve('/', path)

  const mod = modules[path]; // Object.create(modules[path]) 
  if (mod) {
    return mod;
  }

  // if we didn't find the module, we need to create it
  // recurse backwards through the path, to ensure that ancestors are generated root-to-leaf
  Spiderplant(dirname(path)); 
  // having ensured our ancestry is in place, add ourselves 
  addModule(path, {}, []); 

  // return modules[path]
  return modules[path]; // Object.create(modules[path])
}

Spiderplant.injectFsRoot = function (fsNodeRoot) {

  const mod = modules['/'];
  Object.setPrototypeOf(mod, {
    get fsNode() {
      return fsNodeRoot.walk(this.S.path)
    },
    get directory() {
      return this.fsNode;
    },
    get file () {
      return this.fsNode;
    }
  });

  const DirProto = Object.getPrototypeOf(fsNodeRoot);
  Object.defineProperty(DirProto, 'module', {
    get: function () {
      return Spiderplant(this.relativePath);
    }
  })
  
}

