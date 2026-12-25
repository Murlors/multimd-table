use multimd_table_core::core::{Options, Scanner, parse_table, text};
use multimd_table_core::wire::{Input, Output};
use multimd_table_core::writer::decode_and_write;

#[test]
fn snapshots_do_not_change_after_rowspan_extension() {
    let mut scanner = Scanner::new(Options(26));
    assert!(scanner.push(&text("A|B"), 0));
    assert!(scanner.push(&text("-|-"), 4));
    assert!(scanner.push(&text("x||"), 8));
    let first = scanner.finish().unwrap();
    assert!(scanner.push(&text("^^||"), 12));
    assert_eq!(
        first.cells[first.sections[1].rows[0].cells.start].rowspan,
        1
    );
    let second = scanner.finish().unwrap();
    assert_eq!(
        second.cells[second.sections[1].rows[0].cells.start].rowspan,
        2
    );
    let before = scanner.finish();
    assert!(!scanner.push(&text("rejected"), 17));
    assert_eq!(scanner.finish(), before);
}

#[test]
fn empty_and_mixed_eol_inputs_are_safe() {
    assert!(parse_table(&[], Options(24)).is_none());
    let model = parse_table(&text("A|B\r\n-|-\rx|y"), Options(24)).unwrap();
    assert_eq!(model.sections[1].rows[0].range.start, 9);
    assert_eq!(model.range.end, 12);
}

#[test]
fn inline_boundaries_and_spilled_boundaries_preserve_columns() {
    use multimd_table_core::core::cell_bounds;
    for width in 2..=20 {
        for outer in [false, true] {
            let mut row = vec!["a"; width].join("|");
            if outer {
                row = format!("|{row}|");
            }
            let units = text(&row);
            let expected: Vec<_> = if outer {
                (0..=width).map(|i| (i * 2) as isize).collect()
            } else {
                std::iter::once(-1)
                    .chain((1..width).map(|i| (i * 2 - 1) as isize))
                    .chain(std::iter::once(units.len() as isize))
                    .collect()
            };
            assert_eq!(cell_bounds(&units), expected);
            let source = text(&format!("{row}\n{}\n{row}", vec!["-"; width].join("|")));
            let table = parse_table(&source, Options(24)).unwrap();
            assert_eq!(table.columns.len(), width);
            assert_eq!(table.sections[1].rows[0].cells.len(), width);
        }
    }
}

#[test]
fn multiline_rowspan_markers_use_joined_trimmed_content() {
    for (first, second, merged) in [
        (" ^^ ", "   ", true),
        ("   ", " ^^ ", true),
        (" ^ ", " ^ ", false),
        (" ^^ ", " x ", false),
    ] {
        let source = text(&format!("A|B\n-|-\nx|y\n|{first}| z |\\\n|{second}| q |"));
        let table = parse_table(&source, Options(27)).unwrap();
        let rows = &table.sections[1].rows;
        assert_eq!(
            table.cells[rows[0].cells.start].rowspan,
            if merged { 2 } else { 1 }
        );
        assert_eq!(rows[1].cells.len(), if merged { 1 } else { 2 });
        let cell = &table.cells[rows[1].cells.end - 1];
        assert_eq!(cell.segments.len(), 2);
        assert_eq!(
            cell.segments
                .iter()
                .map(|r| &source[r.start..r.end])
                .collect::<Vec<_>>(),
            vec![&text(" z")[..], &text(" q")[..]]
        );
    }
}

#[test]
fn writer_requests_reject_every_truncation_and_trailing_bytes() {
    let mut output = Output::new();
    for n in [1, 0, 0, 1, 1, 1, 1, 0, 1, 1, 0] {
        output.number(n);
    }
    output.text(&text("hello"));
    output.number(0);
    assert_eq!(
        decode_and_write(&output.0).unwrap(),
        text("|---|\n| hello |")
    );
    let mut unaligned = vec![0];
    unaligned.extend_from_slice(&output.0);
    assert_eq!(
        decode_and_write(&unaligned[1..]).unwrap(),
        text("|---|\n| hello |")
    );
    for end in 0..output.0.len() {
        assert!(decode_and_write(&output.0[..end]).is_err(), "prefix {end}");
    }
    output.0.extend_from_slice(&[0, 0]);
    assert!(decode_and_write(&output.0).is_err());
}

#[test]
fn wire_lengths_cannot_read_outside_the_request() {
    for bytes in [&[255, 255, 255, 255][..], &[1, 0, 0, 0, 0][..]] {
        assert!(Input::new(bytes).text().is_err());
    }
}

#[test]
fn ffi_returns_owned_json_preserving_surrogates_and_controls() {
    use multimd_table_core::{mm_parse_json, mm_result_free, mm_result_len, mm_result_ptr};
    let mut source = text("A|B\n-|-\n");
    source.extend([0xd800, 0, 124, 0xd83d, 0xde00]);
    unsafe {
        let response = mm_parse_json(source.as_ptr(), source.len(), 24);
        let bytes = std::slice::from_raw_parts(mm_result_ptr(response), mm_result_len(response));
        let json = std::str::from_utf8(bytes).unwrap();
        assert!(json.contains("\\ud800\\u0000"));
        assert!(json.contains('😀'));
        mm_result_free(response);
    }
}

#[test]
fn ffi_tolerates_null_with_zero_length_and_null_frees() {
    use multimd_table_core::{
        mm_bounds, mm_free, mm_parse_compact, mm_parse_json, mm_result_free, mm_scanner_free,
    };
    unsafe {
        let json = mm_parse_json(std::ptr::null(), 0, 24);
        let compact = mm_parse_compact(std::ptr::null(), 0, 24);
        let bounds = mm_bounds(std::ptr::null(), 0);
        mm_result_free(json);
        mm_result_free(compact);
        mm_result_free(bounds);
        mm_result_free(std::ptr::null_mut());
        mm_scanner_free(std::ptr::null_mut());
        mm_free(std::ptr::null_mut(), 0);
    }
}

#[test]
fn writer_protects_non_first_rowspan_head_delimiters_captions_and_tab_code() {
    use multimd_table_core::core::Column;
    use multimd_table_core::writer::{
        WriteCaption, WriteCell, WriteSection, WriteTable, stringify,
    };
    use std::borrow::Cow;

    let full_options = Options(31);
    let cell = |value: &str, block: bool| WriteCell {
        column: 0,
        colspan: 1,
        rowspan: 1,
        block,
        value: Cow::Owned(text(value)),
    };

    // A solitary ^^ after the first line must be escaped so re-parsing does not silently merge it into the previous row.
    let rowspan_table = WriteTable {
        columns: vec![Column {
            align: 0,
            wrap: false,
        }],
        sections: vec![WriteSection {
            head: false,
            rows: vec![vec![cell("above", false)], vec![cell("\n^^", true)]],
        }],
        caption: None,
    };
    let written = stringify(&rowspan_table).unwrap();
    let parsed = parse_table(&written, full_options).unwrap();
    assert_eq!(parsed.sections[0].rows.len(), 2);
    assert_eq!(
        parsed.cells[parsed.sections[0].rows[0].cells.start].rowspan,
        1
    );
    assert_eq!(parsed.sections[0].rows[1].cells.len(), 1);

    // A multiline header ending with a delimiter-like line must not truncate the header or lose column alignment.
    for value in ["Title\n---", "---\n==="] {
        let head_table = WriteTable {
            columns: vec![Column {
                align: 3,
                wrap: false,
            }],
            sections: vec![
                WriteSection {
                    head: true,
                    rows: vec![vec![cell(value, true)]],
                },
                WriteSection {
                    head: false,
                    rows: vec![vec![cell("body", false)]],
                },
            ],
            caption: None,
        };
        let written = stringify(&head_table).unwrap();
        let parsed = parse_table(&written, full_options).unwrap();
        assert_eq!(parsed.columns[0].align, 3, "{value}");
        assert_eq!(parsed.sections.len(), 2, "{value}");
        assert_eq!(parsed.sections[1].rows.len(), 1, "{value}");
    }

    // Mismatched brackets, trailing backslashes, and space-separated pseudo-labels must be explicitly rejected.
    for bad_caption in ["a] [b", "a[b", "a]", "foo\\"] {
        let table = WriteTable {
            columns: vec![Column {
                align: 0,
                wrap: false,
            }],
            sections: vec![WriteSection {
                head: false,
                rows: vec![vec![cell("x", false)]],
            }],
            caption: Some(WriteCaption {
                value: Cow::Owned(text(bad_caption)),
                id: None,
                bottom: false,
            }),
        };
        assert!(stringify(&table).is_err(), "{bad_caption}");
    }

    // 1–3 spaces followed by a tab expand to 4 columns (indented code block) and must be rejected when containing pipes.
    for indented in [" \tcode|pipe", "  \tcode|pipe", "   \tcode|pipe"] {
        let table = WriteTable {
            columns: vec![Column {
                align: 0,
                wrap: false,
            }],
            sections: vec![WriteSection {
                head: false,
                rows: vec![vec![cell(indented, true)]],
            }],
            caption: None,
        };
        assert!(stringify(&table).is_err(), "{indented}");
    }

    // Trailing whitespace on any physical line inside Raw HTML (including Unicode whitespace and unclosed ends) must be rejected when not lossless; blank lines and trailing spaces inside a closed tag remain allowed.
    for bad_html in [
        "<code>space \u{2028}\nnext</code>",
        "<pre>line\u{00a0}\nnext</pre>",
        "<pre>unclosed ",
        "<pre>unclosed\u{3000}",
    ] {
        let table = WriteTable {
            columns: vec![Column {
                align: 0,
                wrap: false,
            }],
            sections: vec![WriteSection {
                head: false,
                rows: vec![vec![cell(bad_html, true)]],
            }],
            caption: None,
        };
        assert!(stringify(&table).is_err(), "{bad_html:?}");
    }
    for good_html in ["<pre>a\n\nb</pre>", "<code>inline </code>"] {
        let table = WriteTable {
            columns: vec![Column {
                align: 0,
                wrap: false,
            }],
            sections: vec![WriteSection {
                head: false,
                rows: vec![vec![cell(good_html, true)]],
            }],
            caption: None,
        };
        assert!(stringify(&table).is_ok(), "{good_html:?}");
    }
}
