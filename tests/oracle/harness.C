// Runs maildrop 3.2.1's real lexer+parser on a file.
//   harness parse FILE   -> exit 0 if OK, 75 + maildrop's message on stderr if not
//   harness tokens FILE  -> one token per line: LINE<TAB>NAME
#include "config.h"
#include "recipe.h"
#include "lexer.h"
#include "funcs.h"
#include <cstring>
MErr merr; MaildropStub maildrop;
void outofmem() { fputs("out of memory\n", stderr); exit(1); }
void add_integer(std::string &s, unsigned long n) { s += std::to_string(n); }
int main(int argc, char **argv) {
	if (argc != 3) { fputs("usage: harness parse|tokens FILE\n", stderr); return 2; }
	Lexer in;
	if (in.Open(argv[2]) < 0) { perror(argv[2]); return 2; }
	if (!strcmp(argv[1], "tokens")) {
		Token t;
		do { in.token(t); printf("%d\t%s\n", in.Linenum(), t.Name()); }
		while (t.Type() != Token::eof && t.Type() != Token::error);
		return 0;
	}
	Recipe r;
	return r.ParseRecipe(in) < 0 ? 75 : 0;
}
