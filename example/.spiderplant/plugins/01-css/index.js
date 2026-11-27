function CssPlugin (spiderplant) {

	// as designed, this runs server-side, but there's not reason it COULDN'T just run right in the client
	// this is what I mean when I think about the fsAccess routes obviating the custom handlers almost entirely 
	spiderplant.css = async function () {
		const cssText = [];
		try {
			const cssFiles = (await this.directory.walk('.spiderplant').children())
													.filter(child => child.name.toLowerCase().endsWith(".css"));
			for (const fsNode of cssFiles) {
				// not sure how I feel about all the try/catch that's flying around right now ...
				// but, we can give it a whirl - might not be too bad ...
				try { cssText.push(await fsNode.text()) }
				catch (e) {}
			}
		} 
		catch (e) {}


		const parentCss = await this.S.parent?.css() 
		if (parentCss) {
			cssText.unshift(parentCss)
		}

		return cssText.join('\n\n')
	}

	spiderplant.S.routes.push(["get", "/style.css",
		async function (req, res, next) {
			const css = await this.css();
			res.type("text/css");
			res.send(css);
			res.end();
		}
	]);
}
CssPlugin.propagate = true;

module.exports = CssPlugin;

async function cssText (file) {
	return `/* ${file.path} */\n${ (await file.text()).toString() }`
}