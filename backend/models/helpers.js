function stripFields(ret, fields) {
  fields.forEach((field) => {
    delete ret[field];
  });

  delete ret.__v;
  return ret;
}

function buildBaseTransform(hiddenFields = []) {
  return {
    versionKey: false,
    transform: (doc, ret) => stripFields(ret, hiddenFields)
  };
}

module.exports = {
  buildBaseTransform
};
