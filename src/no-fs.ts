const only = () => { throw new Error("not available in a browser"); };
export { only as mkdir, only as readFile, only as rename, only as unlink, only as writeFile };
