// Prepare step: the same random stimulus inside the input domain on a model of avg2; one output line for each cycle.
`timescale 1ns/1ps
module match_tb;
    reg clk = 0, rst = 1, en = 0;
    reg signed [7:0] x = 0;
    wire signed [7:0] y;
    avg2 dut (.clk(clk), .rst(rst), .en(en), .x(x), .y(y));
    always #5 clk = ~clk;

    integer seed = 20261129;
    integer cycles, k, fd;
    reg [1023:0] out;
    initial begin
        if (!$value$plusargs("out=%s", out) || !$value$plusargs("cycles=%d", cycles)) begin
            $display("usage: +out=<file> +cycles=<n>");
            $finish;
        end
        fd = $fopen(out, "w");
        @(negedge clk);
        @(negedge clk);
        rst = 0;
        for (k = 0; k < cycles; k = k + 1) begin
            x = $urandom(seed) % 256;
            en = $urandom(seed) % 8 != 0;
            rst = $urandom(seed) % 4096 == 0;
            @(negedge clk);
            $fdisplay(fd, "%0d", y);
        end
        $fclose(fd);
        $finish;
    end
endmodule
