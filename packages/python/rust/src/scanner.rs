use crate::{
    flags,
    model::{self, Source},
    text,
};
use multimd_table_core::core::{Options, Scanner};
use pyo3::{
    class::gc::{PyTraverseError, PyVisit},
    exceptions::{PyRuntimeError, PyValueError},
    intern,
    prelude::*,
    types::{PyAny, PyBool, PyDict, PyInt, PyString},
};

#[pyclass(module = "multimd_table", name = "TableScanner")]
pub struct TableScanner {
    inner: Option<Scanner<'static>>,
    options: Option<Py<PyDict>>,
    source: Vec<u16>,
    offsets: Vec<(usize, usize)>,
    remap: bool,
    bits: u32,
}
impl TableScanner {
    fn configure(&mut self, py: Python<'_>) -> PyResult<()> {
        let options = self
            .options
            .as_ref()
            .ok_or_else(|| PyRuntimeError::new_err("Scanner is disposed"))?
            .bind(py);
        let keys = [
            intern!(py, "multiline"),
            intern!(py, "rowspan"),
            intern!(py, "headerless"),
            intern!(py, "multibody"),
            intern!(py, "autolabel"),
        ];
        let mut bits = 0;
        for (index, key) in keys.iter().enumerate() {
            let value = options
                .get_item(key)?
                .ok_or_else(|| PyValueError::new_err(format!("Missing option '{key}'")))?;
            bits |= u32::from(value.extract::<bool>()?) << index;
        }
        self.inner
            .as_mut()
            .ok_or_else(|| PyRuntimeError::new_err("Scanner is disposed"))?
            .options = Options(bits);
        Ok(())
    }
}

#[pymethods]
impl TableScanner {
    #[new]
    #[pyo3(signature = (*, multiline=false, rowspan=false, headerless=false, multibody=true, autolabel=true))]
    fn new(
        py: Python<'_>,
        multiline: bool,
        rowspan: bool,
        headerless: bool,
        multibody: bool,
        autolabel: bool,
    ) -> PyResult<Self> {
        let settings = [multiline, rowspan, headerless, multibody, autolabel];
        let options = PyDict::new(py);
        let keys = [
            intern!(py, "multiline"),
            intern!(py, "rowspan"),
            intern!(py, "headerless"),
            intern!(py, "multibody"),
            intern!(py, "autolabel"),
        ];
        for (key, value) in keys.iter().zip(settings) {
            options.set_item(key, value)?;
        }
        Ok(Self {
            inner: Some(Scanner::new(flags(settings))),
            options: Some(options.unbind()),
            source: Vec::new(),
            offsets: Vec::new(),
            remap: false,
            bits: 0,
        })
    }
    #[getter]
    fn options(&self, py: Python<'_>) -> PyResult<Py<PyDict>> {
        self.options
            .as_ref()
            .map(|options| options.clone_ref(py))
            .ok_or_else(|| PyRuntimeError::new_err("Scanner is disposed"))
    }
    #[getter]
    fn accepted(&self) -> bool {
        self.bits & 1 != 0
    }
    #[getter]
    fn committed(&self) -> bool {
        self.bits & 2 != 0
    }
    #[getter]
    fn finished(&self) -> bool {
        self.bits & 4 != 0
    }
    #[getter]
    fn disposed(&self) -> bool {
        self.inner.is_none()
    }

    /// Line input excludes line endings; offset and all public ranges are measured in UTF-16 code units.
    fn push(
        &mut self,
        py: Python<'_>,
        line: &Bound<'_, PyAny>,
        offset: &Bound<'_, PyAny>,
    ) -> PyResult<bool> {
        if self.inner.is_none() {
            return Err(PyRuntimeError::new_err("Scanner is disposed"));
        }
        if self.finished() {
            return Ok(false);
        }
        let line = text::from_python(line.cast::<PyString>()?)?;
        let invalid = || PyValueError::new_err("Expected a nonnegative safe UTF-16 offset");
        if offset.is_instance_of::<PyBool>() || !offset.is_instance_of::<PyInt>() {
            return Err(invalid());
        }
        let offset = offset.extract::<usize>().map_err(|_| invalid())?;
        if offset
            .checked_add(line.len())
            .is_none_or(|end| end > 9_007_199_254_740_991)
        {
            return Err(invalid());
        }
        let local = self.source.len();
        if local
            .checked_add(line.len())
            .is_none_or(|end| end > u32::MAX as usize)
        {
            return Err(PyValueError::new_err(
                "Table input exceeds the shared 32-bit local coordinate space",
            ));
        }
        self.configure(py)?;
        let inner = self.inner.as_mut().unwrap();
        let accepted = inner.push(&line, local);
        self.bits = inner.flags();
        if accepted {
            self.offsets.push((local, offset));
            self.remap |= local != offset;
            self.source.extend_from_slice(&line);
            self.source.push(10);
        }
        Ok(accepted)
    }
    /// Return an independent snapshot without ending the scan; subsequent push calls do not mutate returned models.
    fn finish(&mut self, py: Python<'_>) -> PyResult<Py<PyAny>> {
        self.configure(py)?;
        let inner = self.inner.as_ref().unwrap();
        let table = py.detach(|| inner.finish());
        let offsets = if self.remap {
            self.offsets.as_slice()
        } else {
            &[]
        };
        model::table(py, table.as_ref(), Source::new(&self.source, offsets))
    }
    /// Reset scanner state for a new table while preserving allocated native buffers; raises if already disposed.
    fn reset(&mut self) -> PyResult<()> {
        let inner = self
            .inner
            .as_mut()
            .ok_or_else(|| PyRuntimeError::new_err("Scanner is disposed"))?;
        inner.reset();
        self.source.clear();
        self.offsets.clear();
        self.remap = false;
        self.bits = 0;
        Ok(())
    }
    /// Explicitly and idempotently release native state and buffered source text; existing snapshots remain valid.
    fn dispose(&mut self) {
        self.inner = None;
        self.source = Vec::new();
        self.offsets = Vec::new();
        self.remap = false;
    }
    fn __enter__(slf: PyRef<'_, Self>) -> PyResult<PyRef<'_, Self>> {
        if slf.disposed() {
            return Err(PyRuntimeError::new_err("Scanner is disposed"));
        }
        Ok(slf)
    }
    fn __exit__(
        &mut self,
        _kind: &Bound<'_, PyAny>,
        _value: &Bound<'_, PyAny>,
        _traceback: &Bound<'_, PyAny>,
    ) -> bool {
        self.dispose();
        false
    }
    fn __traverse__(&self, visit: PyVisit<'_>) -> Result<(), PyTraverseError> {
        if let Some(options) = &self.options {
            visit.call(options)?;
        }
        Ok(())
    }
    fn __clear__(&mut self) {
        self.dispose();
        self.options = None;
    }
}
