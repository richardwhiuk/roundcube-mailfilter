#pragma once
#include <string>
#define SLASH_CHAR '/'
struct MaildropStub { int embedded_mode=0; int verbose_level=0; };
extern MaildropStub maildrop;
#define VerboseLevel() maildrop.verbose_level
void outofmem();
void add_integer(std::string &, unsigned long);
