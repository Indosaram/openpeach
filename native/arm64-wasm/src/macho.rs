use std::collections::{HashMap, HashSet};

pub const MH_MAGIC_64: u32 = 0xFEED_FACF;
pub const FAT_MAGIC_BE: u32 = 0xCAFE_BABE;
pub const LC_SEGMENT_64: u32 = 0x19;
pub const LC_SYMTAB: u32 = 0x02;

pub const ARM64_RELOC_BRANCH26: u8 = 2;
pub const ARM64_RELOC_PAGE21: u8 = 3;
pub const ARM64_RELOC_PAGEOFF12: u8 = 4;
pub const ARM64_RELOC_ADDEND: u8 = 10;

#[derive(Debug, Clone)]
pub struct MachOSymbol {
    pub name: String,
    pub offset_in_text: usize,
    pub section_index: u8,
}

#[derive(Debug, Clone)]
pub struct MachOAllSymbol {
    pub name: String,
    pub section_index: u8,
    pub value: u64,
    pub is_defined: bool,
}

#[derive(Debug, Clone)]
pub struct MachODataSection {
    pub seg_name: String,
    pub sect_name: String,
    pub section_index: u8,
    pub vmaddr: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct MachOTextReloc {
    pub offset: usize,
    pub r_type: u8,
    pub is_extern: bool,
    pub sym_num: usize,
    pub sym_name: Option<String>,
    pub addend: i32,
}

#[derive(Debug, Clone)]
pub struct ParsedArm64MachO {
    pub text_bytes: Vec<u8>,
    pub text_vmaddr: u64,
    pub symbols: Vec<MachOSymbol>,
    pub all_symbols: HashMap<usize, MachOAllSymbol>,
    pub data_sections: Vec<MachODataSection>,
    pub branch_relocs: HashMap<usize, String>,
    pub text_relocs: HashMap<usize, MachOTextReloc>,
    pub all_reloc_offsets: HashSet<usize>,
    pub objc_class_count: usize,
    pub objc_selref_count: usize,
}

fn read_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_u32_be(b: &[u8], off: usize) -> u32 {
    u32::from_be_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_i32(b: &[u8], off: usize) -> i32 {
    i32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_u64(b: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        b[off], b[off + 1], b[off + 2], b[off + 3], b[off + 4], b[off + 5], b[off + 6], b[off + 7],
    ])
}

fn sign_extend_24(v: u32) -> i32 {
    ((v << 8) as i32) >> 8
}

pub fn extract_arm64_slice_from_fat(bytes: &[u8]) -> &[u8] {
    if bytes.len() < 8 || read_u32_be(bytes, 0) != FAT_MAGIC_BE {
        return bytes;
    }
    let nfat = read_u32_be(bytes, 4) as usize;
    for i in 0..nfat {
        let off = 8 + i * 20;
        if off + 20 > bytes.len() {
            break;
        }
        let cputype = read_u32_be(bytes, off);
        let slice_off = read_u32_be(bytes, off + 8) as usize;
        let slice_sz = read_u32_be(bytes, off + 12) as usize;
        if cputype == 0x0100_000C && slice_off.saturating_add(slice_sz) <= bytes.len() {
            return &bytes[slice_off..slice_off + slice_sz];
        }
    }
    bytes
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

fn is_embeddable_data_section(sectname: &str) -> bool {
    matches!(
        sectname,
        "__cstring"
            | "__const"
            | "__data"
            | "__rodata"
            | "__literal4"
            | "__literal8"
            | "__literal16"
            | "__ustring"
    )
}

pub fn parse_arm64_macho(raw_bytes: &[u8]) -> Result<ParsedArm64MachO, String> {
    let bytes = extract_arm64_slice_from_fat(raw_bytes);
    if bytes.len() < 32 || read_u32(bytes, 0) != MH_MAGIC_64 {
        return Err("Not a 64-bit little-endian Mach-O binary (expected 0xFEEDFACF).".to_string());
    }
    let cputype = read_u32(bytes, 4);
    if cputype != 0x0100_000C {
        return Err(format!(
            "Unsupported Mach-O cputype 0x{:08x} (expected ARM64 0x0100000c).",
            cputype
        ));
    }
    let ncmds = read_u32(bytes, 16) as usize;
    let mut offset = 32usize;
    let mut text_bytes = Vec::new();
    let mut text_vmaddr = 0u64;
    let mut text_sect_idx = 0u8;
    let mut text_reloff = 0usize;
    let mut text_nreloc = 0usize;
    let mut sect_counter = 0u8;
    let mut objc_class_count = 0usize;
    let mut objc_selref_count = 0usize;
    let mut symoff = 0usize;
    let mut nsyms = 0usize;
    let mut stroff = 0usize;
    let mut strsize = 0usize;
    let mut data_sections = Vec::new();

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
                let segname = std::str::from_utf8(&bytes[s_off + 16..s_off + 32])
                    .unwrap_or("")
                    .trim_end_matches('\0');
                let addr = read_u64(bytes, s_off + 32);
                let size_u64 = read_u64(bytes, s_off + 40);
                let fileoff = read_u32(bytes, s_off + 48) as usize;
                let size = usize::try_from(size_u64).unwrap_or(usize::MAX);
                if sectname == "__text"
                    && fileoff.checked_add(size).map_or(false, |e| e <= bytes.len())
                {
                    text_bytes = bytes[fileoff..fileoff + size].to_vec();
                    text_vmaddr = addr;
                    text_sect_idx = sect_counter;
                    text_reloff = read_u32(bytes, s_off + 56) as usize;
                    text_nreloc = read_u32(bytes, s_off + 60) as usize;
                } else if sectname == "__objc_classlist" {
                    objc_class_count += size / 8;
                } else if sectname == "__objc_selrefs" {
                    objc_selref_count += size / 8;
                }
                if is_embeddable_data_section(sectname)
                    && size > 0
                    && fileoff > 0
                    && fileoff.checked_add(size).map_or(false, |e| e <= bytes.len())
                {
                    data_sections.push(MachODataSection {
                        seg_name: segname.to_string(),
                        sect_name: sectname.to_string(),
                        section_index: sect_counter,
                        vmaddr: addr,
                        data: bytes[fileoff..fileoff + size].to_vec(),
                    });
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
    let mut all_symbols = HashMap::new();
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
            let is_defined = (n_type & 0xE0) == 0 && (n_type & 0x0E) == 0x0E;
            if let Some(s_start) = stroff.checked_add(strx) {
                if s_start < str_limit {
                    let tail = &bytes[s_start..str_limit];
                    let end = tail.iter().position(|&c| c == 0).unwrap_or(tail.len());
                    if let Ok(raw_name) = std::str::from_utf8(&tail[..end]) {
                        let clean = raw_name.strip_prefix('_').unwrap_or(raw_name).to_string();
                        if !clean.is_empty() {
                            all_symbols.insert(
                                i,
                                MachOAllSymbol {
                                    name: clean.clone(),
                                    section_index: n_sect,
                                    value: n_value,
                                    is_defined,
                                },
                            );
                        }
                        if n_sect == text_sect_idx
                            && text_sect_idx > 0
                            && is_defined
                            && !clean.is_empty()
                            && !clean.starts_with("ltmp")
                            && !clean.starts_with('L')
                            && n_value >= text_vmaddr
                        {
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
    symbols.sort_by_key(|s| s.offset_in_text);

    let mut branch_relocs = HashMap::new();
    let mut text_relocs = HashMap::new();
    let mut all_reloc_offsets = HashSet::new();
    if text_nreloc > 0
        && text_reloff
            .checked_add(text_nreloc.saturating_mul(8))
            .map_or(false, |e| e <= bytes.len())
    {
        let mut pending_addend_addr: Option<usize> = None;
        let mut pending_addend_val: i32 = 0;

        for r in 0..text_nreloc {
            let r_off = text_reloff + r * 8;
            let r_addr = read_i32(bytes, r_off);
            let r_info = read_u32(bytes, r_off + 4);
            if r_addr < 0 {
                continue;
            }
            let addr = r_addr as usize;
            let r_sym_num = (r_info & 0x00FF_FFFF) as usize;
            let is_extern = ((r_info >> 27) & 1) != 0;
            let r_type = ((r_info >> 28) & 0xF) as u8;

            if r_type == ARM64_RELOC_ADDEND {
                pending_addend_addr = Some(addr);
                pending_addend_val = sign_extend_24(r_info & 0x00FF_FFFF);
                continue;
            }

            let addend = if pending_addend_addr == Some(addr) {
                pending_addend_val
            } else {
                0
            };
            pending_addend_addr = None;
            pending_addend_val = 0;

            all_reloc_offsets.insert(addr);
            let sym_name = if is_extern {
                all_symbols.get(&r_sym_num).map(|s| s.name.clone())
            } else {
                None
            };
            if r_type == ARM64_RELOC_BRANCH26 && is_extern {
                if let Some(ref name) = sym_name {
                    branch_relocs.insert(addr, name.clone());
                }
            }
            text_relocs.insert(
                addr,
                MachOTextReloc {
                    offset: addr,
                    r_type,
                    is_extern,
                    sym_num: r_sym_num,
                    sym_name,
                    addend,
                },
            );
        }
    }

    Ok(ParsedArm64MachO {
        text_bytes,
        text_vmaddr,
        symbols,
        all_symbols,
        data_sections,
        branch_relocs,
        text_relocs,
        all_reloc_offsets,
        objc_class_count,
        objc_selref_count,
    })
}
