#pragma once
#include <string>
#include <cstdio>
#include <fcntl.h>
#include <unistd.h>
class Mio {
	std::string data; size_t pos=0; int fdv=-1;
public:
	int Open(const char *f, int) {
		FILE *fp=fopen(f, "rb"); if (!fp) return -1;
		char buf[65536]; size_t n;
		while ((n=fread(buf,1,sizeof buf,fp))>0) data.append(buf,n);
		fclose(fp); fdv=3; pos=0; return fdv;
	}
	int fd() { return fdv; }
	void Close() { fdv=-1; }
	int sgetc() { return pos<data.size() ? (unsigned char)data[pos] : -1; }
	int sbumpc() { return pos<data.size() ? (unsigned char)data[pos++] : -1; }
};
struct MErr {
	void write(const char *s) { fputs(s, stderr); }
	MErr &operator<<(const std::string &s) { fputs(s.c_str(), stderr); return *this; }
	MErr &operator<<(const char *s) { fputs(s, stderr); return *this; }
};
extern MErr merr;
