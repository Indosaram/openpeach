pub const MH_MAGIC_64: u32 = 0xFEEDFACF;
pub const LC_SEGMENT_64: u32 = 0x19;
pub const LC_SYMTAB: u32 = 0x02;

#[derive(Debug, Clone)]
pub struct MachOSymbol {
    pub name: String,
    pub offset_in_text: usize,
    pub section_index: u8,
}

#[derive(Debug, Clone)]
pub struct ParsedArm64MachO {
    pub text_bytes: Vec<u8>,
    pub text_vmaddr: u64,
    pub symbols: Vec<MachOSymbol>,
    pub objc_class_count: usize,
    pub objc_selref_count: usize,
}

fn read_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_u64(b: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        b[off], b[off + 1], b[off + 2], b[off + 3], b[off + 4], b[off + 5], b[off + 6], b[off + 7],
    ])
}

pub fn unpack_bsd_archive(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    if bytes.len() < 8 || &bytes[0..8] != b"!<arch>\n" {
        return Vec::new();
    }
    let mut members = Vec::new();
    let mut pos = 8usize;
    while pos + 60 <= bytes.len() {
        let name_field = std::str::from_utf8(&bytes[pos..pos + 16]).unwrap_or("").trim();
        let size_str = std::str::from_utf8(&bytes[pos + 48..pos + 58]).unwrap_or("0").trim();
        let size = size_str.parse::<usize>().unwrap_or(0);
        let mut data_start = pos + 60;
        let data_end = (data_start + size).min(bytes.len());
        let mut member_name = name_field.to_string();
        if let Some(ext_len_str) = name_field.strip_prefix("#1/") {
            if let Ok(ext_len) = ext_len_str.trim().parse::<usize>() {
                let nend = (data_start + ext_len).min(data_end);
                member_name = std::str::from_utf8(&bytes[data_start..nend])
                    .unwrap_or("")
                    .trim_end_matches('\0')
                    .to_string();
                data_start = nend;
            }
        }
        if !member_name.starts_with("__.SYMDEF") && data_start < data_end {
            members.push((member_name, bytes[data_start..data_end].to_vec()));
        }
        pos = data_end + (data_end % 2);
    }
    members
}

pub fn parse_arm64_macho(bytes: &[u8]) -> Result<ParsedArm64MachO, String> {
    if bytes.len() < 32 || read_u32(bytes, 0) != MH_MAGIC_64 {
        return Err("Not a 64-bit little-endian Mach-O binary (expected 0xFEEDFACF).".to_string());
    }
    let cputype = read_u32(bytes, 4);
    if cputype != 0x0100_000C {
        return Err(format!("Unsupported Mach-O cputype 0x{:08x} (expected ARM64 0x0100000c).", cputype));
    }
    let ncmds = read_u32(bytes, 16) as usize;
    let mut offset = 32usize;
    let mut text_bytes = Vec::new();
    let mut text_vmaddr = 0u64;
    let mut text_sect_idx = 0u8;
    let mut sect_counter = 0u8;
    let mut objc_class_count = 0usize;
    let mut objc_selref_count = 0usize;
    let mut symoff = 0usize;
    let mut nsyms = 0usize;
    let mut stroff = 0usize;
    let mut strsize = 0usize;

    for _ in 0..ncmds {
        if offset.checked_add(8).map_or(true, |e| e > bytes.len()) {
            break;
        }
        let cmd = read_u32(bytes, offset);
        let cmdsize = read_u32(bytes, offset + 4) as usize;
        if cmdsize < 8 || offset.checked_add(cmdsize).map_or(true, |e| e > bytes.len()) {
            break;
        }
        if cmd == LC_SEGMENT_64 && cmdsize >= 72 {
            let nsects = read_u32(bytes, offset + 64) as usize;
            let mut s_off = offset + 72;
            for _ in 0..nsects {
                if s_off.checked_add(80).map_or(true, |e| e > offset + cmdsize) {
                    break;
                }
                sect_counter = sect_counter.saturating_add(1);
                let sectname = std::str::from_utf8(&bytes[s_off..s_off + 16])
                    .unwrap_or("")
                    .trim_end_matches('\0');
                let addr = read_u64(bytes, s_off + 32);
                let size_u64 = read_u64(bytes, s_off + 40);
                let fileoff = read_u32(bytes, s_off + 48) as usize;
                let size = usize::try_from(size_u64).unwrap_or(usize::MAX);
                if sectname == "__text" && fileoff.checked_add(size).map_or(false, |e| e <= bytes.len()) {
                    text_bytes = bytes[fileoff..fileoff + size].to_vec();
                    text_vmaddr = addr;
                    text_sect_idx = sect_counter;
                } else if sectname == "__objc_classlist" {
                    objc_class_count += size / 8;
                } else if sectname == "__objc_selrefs" {
                    objc_selref_count += size / 8;
                }
                s_off += 80;
            }
        } else if cmd == LC_SYMTAB && cmdsize >= 24 {
            symoff = read_u32(bytes, offset + 8) as usize;
            nsyms = read_u32(bytes, offset + 12) as usize;
            stroff = read_u32(bytes, offset + 16) as usize;
            strsize = read_u32(bytes, offset + 20) as usize;
        }
        offset += cmdsize;
    }

    let mut symbols = Vec::new();
    let sym_end = nsyms.checked_mul(16).and_then(|sz| symoff.checked_add(sz));
    let str_end = stroff.checked_add(strsize);
    if nsyms > 0
        && sym_end.map_or(false, |e| e <= bytes.len())
        && str_end.map_or(false, |e| e <= bytes.len())
    {
        let str_limit = str_end.unwrap();
        for i in 0..nsyms {
            let entry = symoff + i * 16;
            let strx = read_u32(bytes, entry) as usize;
            let n_type = bytes[entry + 4];
            let n_sect = bytes[entry + 5];
            let n_value = read_u64(bytes, entry + 8);
            if n_sect == text_sect_idx
                && text_sect_idx > 0
                && (n_type & 0xE0) == 0
                && (n_type & 0x0E) == 0x0E
            {
                if let Some(s_start) = stroff.checked_add(strx) {
                    if s_start < str_limit {
                        let tail = &bytes[s_start..str_limit];
                        let end = tail.iter().position(|&c| c == 0).unwrap_or(tail.len());
                        if let Ok(raw_name) = std::str::from_utf8(&tail[..end]) {
                            let clean = raw_name.strip_prefix('_').unwrap_or(raw_name).to_string();
                            if !clean.is_empty() && n_value >= text_vmaddr {
                                symbols.push(MachOSymbol {
                                    name: clean,
                                    offset_in_text: (n_value - text_vmaddr) as usize,
                                    section_index: n_sect,
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    symbols.sort_by_key(|s| s.offset_in_text);

    Ok(ParsedArm64MachO {
        text_bytes,
        text_vmaddr,
        symbols,
        objc_class_count,
        objc_selref_count,
    })
}
