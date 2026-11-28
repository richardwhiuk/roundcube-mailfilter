#pragma once
#include <string>
class Recipe;
class RecipeNode {
public:
	RecipeNode *prevNode=0, *nextNode=0, *parentNode=0, *prevSibling=0, *nextSibling=0, *firstChild=0, *lastChild=0;
	std::string str; int linenum=0;
	friend class Recipe;
	enum RecipeNodeType { statementlist, assignment, qstring, sqstring, btstring, regexpr, add, subtract, multiply, divide,
		lessthan, lessthanoreq, greaterthan, greaterthanoreq, equal, notequal, concat, logicalor, logicaland, bitwiseor,
		bitwiseand, logicalnot, bitwisenot, strlessthan, strlessthanoreq, strgreaterthan, strgreaterthanoreq, strequal,
		strnotequal, strlength, strsubstr, strregexp, ifelse, whileloop, deliver, delivercc, exception, echo, xfilter,
		system, dotlock, flock, logfile, log, include, exit, foreach, getaddr, lookup, escape, to_lower, to_upper, hasaddr,
		gdbmopen, gdbmclose, gdbmfetch, gdbmstore, timetoken, importtoken, unset } nodeType;
	RecipeNode(RecipeNodeType t) : nodeType(t) {}
	void Evaluate(Recipe &, std::string &) {}
	void AppendSibling(RecipeNode *c) {
		c->parentNode=this; c->prevSibling=lastChild;
		if (lastChild) lastChild->nextSibling=c; else firstChild=c;
		lastChild=c;
	}
};
