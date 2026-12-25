// Package multimd verifies calling the shared Rust core from Go via the C ABI; not a published Go package.
package multimd

/*
#cgo CFLAGS: -I${SRCDIR}/../../include
#cgo LDFLAGS: -L${SRCDIR}/../../target/release -lmultimd_table_core
#cgo darwin linux LDFLAGS: -Wl,-rpath,${SRCDIR}/../../target/release
#include "multimd_table.h"
*/
import "C"

import (
	"encoding/json"
	"fmt"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
	"unsafe"
)

// Text stores raw UTF-16 code units, including lone surrogates; do not replace with plain JSON string decoding.
type Text []uint16

// String formats Text for display; lone surrogates are replaced per Go utf16.Decode rules while Text retains the raw units.
func (t Text) String() string { return string(utf16.Decode(t)) }

func (t *Text) UnmarshalJSON(data []byte) error {
	if len(data) < 2 || data[0] != '"' || data[len(data)-1] != '"' {
		return fmt.Errorf("expected JSON string")
	}
	var units []uint16
	for i := 1; i < len(data)-1; {
		if data[i] == '\\' {
			if i+1 >= len(data)-1 {
				return fmt.Errorf("truncated escape")
			}
			if data[i+1] == 'u' {
				if i+6 > len(data)-1 {
					return fmt.Errorf("truncated unicode escape")
				}
				n, err := strconv.ParseUint(string(data[i+2:i+6]), 16, 16)
				if err != nil {
					return err
				}
				units = append(units, uint16(n))
				i += 6
				continue
			}
			var c uint16
			switch data[i+1] {
			case '"', '\\', '/':
				c = uint16(data[i+1])
			case 'b':
				c = '\b'
			case 'f':
				c = '\f'
			case 'n':
				c = '\n'
			case 'r':
				c = '\r'
			case 't':
				c = '\t'
			default:
				return fmt.Errorf("invalid escape")
			}
			units = append(units, c)
			i += 2
			continue
		}
		r, size := utf8.DecodeRune(data[i : len(data)-1])
		if r == utf8.RuneError && size == 1 {
			return fmt.Errorf("invalid UTF-8 response")
		}
		if r <= 0xffff {
			units = append(units, uint16(r))
		} else {
			a, b := utf16.EncodeRune(r)
			units = append(units, uint16(a), uint16(b))
		}
		i += size
	}
	*t = units
	return nil
}

type Range struct {
	Start uint32 `json:"start"`
	End   uint32 `json:"end"`
}
type Column struct {
	Align *string `json:"align"`
	Wrap  bool    `json:"wrap"`
}
type Cell struct {
	Column   uint32  `json:"column"`
	Colspan  uint32  `json:"colspan"`
	Rowspan  uint32  `json:"rowspan"`
	Align    *string `json:"align"`
	Wrap     bool    `json:"wrap"`
	Block    bool    `json:"block"`
	Value    Text    `json:"value"`
	Range    Range   `json:"range"`
	Segments []Range `json:"segments"`
}
type Row struct {
	Cells []Cell `json:"cells"`
	Range Range  `json:"range"`
}
type Section struct {
	Kind  string `json:"kind"`
	Rows  []Row  `json:"rows"`
	Range Range  `json:"range"`
}
type Caption struct {
	Value        Text   `json:"value"`
	ID           *Text  `json:"id"`
	Side         string `json:"side"`
	Range        Range  `json:"range"`
	ContentRange Range  `json:"contentRange"`
}
type Table struct {
	Type     string    `json:"type"`
	Columns  []Column  `json:"columns"`
	Caption  *Caption  `json:"caption"`
	Sections []Section `json:"sections"`
	Range    Range     `json:"range"`
}

const DefaultOptions uint32 = 24

// Parse reads standard Go UTF-8 text; source coordinates are always UTF-16 code units, not byte indices.
func Parse(source string, flags uint32) (*Table, error) {
	return ParseUTF16(utf16.Encode([]rune(source)), flags)
}

// ParseUTF16 passes lone surrogates losslessly; Rust does not retain Go pointers beyond the call.
func ParseUTF16(source []uint16, flags uint32) (*Table, error) {
	var empty uint16
	pointer := &empty
	if len(source) > 0 {
		pointer = &source[0]
	}
	result := C.mm_parse_json((*C.uint16_t)(unsafe.Pointer(pointer)), C.size_t(len(source)), C.uint32_t(flags))
	defer C.mm_result_free(result)
	length := C.mm_result_len(result)
	if uint64(length) > uint64(^uint(0)>>1) {
		return nil, fmt.Errorf("response exceeds address space")
	}
	bytes := unsafe.Slice((*byte)(unsafe.Pointer(C.mm_result_ptr(result))), int(length))
	var table *Table
	if err := json.Unmarshal(bytes, &table); err != nil {
		return nil, err
	}
	return table, nil
}
